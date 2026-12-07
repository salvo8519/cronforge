import crypto from 'node:crypto';
import type { Response } from 'express';
import { connect, StringCodec, type NatsConnection } from 'nats';
import { generateSecureToken, hmacSha256Hex, sha256Hex } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { KmsService } from './kms.js';
import {
  DEFAULT_AGENT_MTLS_POLICY,
  Ed25519ReleaseSigner,
  normalizeCertFingerprint,
} from './ed25519.js';
import type {
  AgentEnrollmentTokenRecord,
  AgentMtlsPolicyConfig,
  AgentReleaseManifestRecord,
  AgentTransportMode,
  AgentTransportStrategy,
  RemoteAgentRecord,
  WorkerQueueConfig,
} from './types.js';

export interface RemoteDispatchPayload {
  runId: string;
  jobId: string;
  jobName: string;
  version: number;
  runtime: string;
  scriptBody: string;
  env: Record<string, string>;
  redactValues: string[];
  timeoutSeconds: number;
  expectedExitCode: number;
  dryRun: boolean;
  isolationMode: 'local' | 'docker';
  containerImage: string | null;
  memoryLimitMb: number;
  cpuLimit: number;
  networkMode: 'none' | 'bridge';
  mounts: Array<{ hostPath: string; containerPath: string; accessMode: 'ro' | 'rw' }>;
  traceparent?: string | null;
}

export interface AgentTransportStatus {
  configuredStrategy: AgentTransportStrategy;
  effectiveChannel: AgentTransportMode;
  natsConnected: boolean;
  natsUrl: string;
  streamName: string;
  natsError: string | null;
  sseSubscribersCount: number;
}

export interface ExpiredRemoteLease {
  runId: string;
  jobId: string;
  agentId: string | null;
  reason: string;
}

interface SseSubscriber {
  agentId: string;
  tags: Set<string>;
  res: Response;
}

const sc = StringCodec();
const AGENT_OFFLINE_THRESHOLD_MS = 45_000;
const LEASE_GRACE_SECONDS = 45;
const HEARTBEAT_LEASE_EXPIRY_MS = 90_000;

export function buildManifestCanonicalPayload(m: {
  version: string;
  platform: string;
  arch: string;
  downloadUrl: string;
  sha256: string;
  mandatory: boolean;
}): string {
  return [
    m.version.trim(),
    m.platform.trim().toLowerCase(),
    m.arch.trim().toLowerCase(),
    m.downloadUrl.trim(),
    m.sha256.trim().toLowerCase(),
    m.mandatory ? '1' : '0',
  ].join('|');
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export class AgentTransportManager {
  private natsConn: NatsConnection | null = null;
  private natsLastError: string | null = null;
  private sseSubscribers = new Map<string, SseSubscriber>();
  public readonly ed25519: Ed25519ReleaseSigner;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService
  ) {
    this.ed25519 = new Ed25519ReleaseSigner(store, kms);
  }

  public getMtlsPolicy(): AgentMtlsPolicyConfig {
    const raw = this.store.getSetting<Partial<AgentMtlsPolicyConfig>>('agent_mtls_policy', DEFAULT_AGENT_MTLS_POLICY);
    return {
      mode: raw.mode === 'optional' || raw.mode === 'required' ? raw.mode : 'off',
      trustedCaPem: typeof raw.trustedCaPem === 'string' ? raw.trustedCaPem : '',
      allowedFingerprints: Array.isArray(raw.allowedFingerprints)
        ? raw.allowedFingerprints
            .map((f) => normalizeCertFingerprint(String(f)))
            .filter((f): f is string => Boolean(f))
        : [],
      trustProxyHeader: Boolean(raw.trustProxyHeader),
      proxyCertHeader:
        typeof raw.proxyCertHeader === 'string' && raw.proxyCertHeader.trim()
          ? raw.proxyCertHeader.trim().toLowerCase()
          : 'x-ssl-client-cert-sha256',
    };
  }

  public updateMtlsPolicy(patch: Partial<AgentMtlsPolicyConfig>): AgentMtlsPolicyConfig {
    const current = this.getMtlsPolicy();
    const next: AgentMtlsPolicyConfig = {
      mode: patch.mode ?? current.mode,
      trustedCaPem: patch.trustedCaPem !== undefined ? patch.trustedCaPem.trim() : current.trustedCaPem,
      allowedFingerprints:
        patch.allowedFingerprints !== undefined
          ? Array.from(
              new Set(
                patch.allowedFingerprints
                  .map((f) => normalizeCertFingerprint(f))
                  .filter((f): f is string => Boolean(f))
              )
            )
          : current.allowedFingerprints,
      trustProxyHeader: patch.trustProxyHeader !== undefined ? Boolean(patch.trustProxyHeader) : current.trustProxyHeader,
      proxyCertHeader:
        patch.proxyCertHeader !== undefined && patch.proxyCertHeader.trim()
          ? patch.proxyCertHeader.trim().toLowerCase()
          : current.proxyCertHeader,
    };
    this.store.setSetting('agent_mtls_policy', next);
    return next;
  }

  private getReleaseSigningKey(): string {
    return (
      process.env.CRONFORGE_RELEASE_SIGNING_KEY?.trim() ||
      crypto.createHmac('sha256', this.store.kmsConfig.masterKey).update('cronforge-fleet-release-v1').digest('hex')
    );
  }

  public getWorkerConfig(): WorkerQueueConfig {
    return this.store.getSetting<WorkerQueueConfig>('worker_queue', {
      mode: 'local-node',
      agentTransport: 'auto',
      natsEnabled: false,
      natsUrl: process.env.NATS_URL || 'nats://nats-jetstream.internal:4222',
      streamName: 'CRONFORGE_JOBS',
      maxConcurrentJobs: 8,
    });
  }

  public async probeNatsConnection(overrideUrl?: string): Promise<{ connected: boolean; error: string | null }> {
    const cfg = this.getWorkerConfig();
    const url = (overrideUrl ?? cfg.natsUrl ?? '').trim();
    if (!url) {
      this.natsLastError = 'NATS URL is not configured';
      return { connected: false, error: this.natsLastError };
    }

    if (this.natsConn && !this.natsConn.isClosed()) {
      return { connected: true, error: null };
    }

    try {
      const nc = await connect({
        servers: url,
        name: 'cronforge-control-plane',
        timeout: 1200,
        maxReconnectAttempts: 1,
        reconnect: false,
      });
      this.natsConn = nc;
      this.natsLastError = null;
      void nc.closed().then(() => {
        if (this.natsConn === nc) {
          this.natsConn = null;
        }
      });
      return { connected: true, error: null };
    } catch (err) {
      this.natsConn = null;
      this.natsLastError = err instanceof Error ? err.message : 'Unable to reach NATS JetStream broker';
      return { connected: false, error: this.natsLastError };
    }
  }

  public async close(): Promise<void> {
    for (const sub of this.sseSubscribers.values()) {
      try {
        sub.res.end();
      } catch {
        // ignore
      }
    }
    this.sseSubscribers.clear();
    if (this.natsConn) {
      try {
        await this.natsConn.close();
      } catch {
        // ignore
      }
      this.natsConn = null;
    }
  }

  public getStatus(): AgentTransportStatus {
    const cfg = this.getWorkerConfig();
    const strategy: AgentTransportStrategy = cfg.agentTransport || (cfg.natsEnabled ? 'auto' : 'https-sse');
    const natsConnected = Boolean(this.natsConn && !this.natsConn.isClosed());
    let effectiveChannel: AgentTransportMode = 'https-sse';
    if ((strategy === 'nats' || strategy === 'auto') && natsConnected) {
      effectiveChannel = 'nats';
    }

    return {
      configuredStrategy: strategy,
      effectiveChannel,
      natsConnected,
      natsUrl: cfg.natsUrl,
      streamName: cfg.streamName,
      natsError: this.natsLastError,
      sseSubscribersCount: this.sseSubscribers.size,
    };
  }

  public registerSseSubscriber(agentId: string, tags: string[], res: Response): () => void {
    this.sseSubscribers.set(agentId, {
      agentId,
      tags: new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean)),
      res,
    });
    this.recordHeartbeat(agentId, 'https-sse');

    const pending = this.findPendingForTags(tags);
    if (pending) {
      try {
        res.write(`event: dispatch\ndata: ${JSON.stringify({ runId: pending.run_id, targetTag: pending.target_tag })}\n\n`);
      } catch {
        // ignore broken pipe
      }
    }

    return () => {
      if (this.sseSubscribers.get(agentId)?.res === res) {
        this.sseSubscribers.delete(agentId);
      }
    };
  }

  public async enqueueForAgent(
    targetTag: string,
    payload: RemoteDispatchPayload
  ): Promise<{ channel: AgentTransportMode; note: string }> {
    const cfg = this.getWorkerConfig();
    const strategy: AgentTransportStrategy = cfg.agentTransport || 'auto';
    const normalizedTag = targetTag.trim().toLowerCase();
    const now = new Date().toISOString();
    const { ciphertext } = this.kms.encrypt(JSON.stringify(payload));

    let chosenChannel: AgentTransportMode = 'https-sse';
    let note = 'Dispatched via HTTPS/SSE Outbound channel';

    if (strategy === 'nats' || (strategy === 'auto' && cfg.natsEnabled)) {
      const probe =
        this.natsConn && !this.natsConn.isClosed()
          ? { connected: true, error: null }
          : await this.probeNatsConnection();

      if (probe.connected && this.natsConn) {
        try {
          const js = this.natsConn.jetstream();
          const subject = `${cfg.streamName.toLowerCase().replace(/[^a-z0-9_]/g, '_')}.tag.${normalizedTag.replace(/[^a-z0-9_-]/g, '_')}`;
          await js.publish(
            subject,
            sc.encode(
              JSON.stringify({
                runId: payload.runId,
                targetTag: normalizedTag,
                queuedAt: now,
              })
            )
          );
          chosenChannel = 'nats';
          note = `Published via NATS JetStream (${subject}) — durable pull path`;
        } catch (err) {
          this.natsLastError = err instanceof Error ? err.message : 'JetStream publish failed';
          chosenChannel = 'https-sse';
          note = `NATS JetStream publish failed (${this.natsLastError}); automatically fell back to HTTPS/SSE Outbound`;
        }
      } else {
        chosenChannel = 'https-sse';
        note =
          strategy === 'auto'
            ? 'Auto transport selected HTTPS/SSE Outbound (NATS broker not reachable)'
            : `NATS unreachable (${probe.error ?? 'offline'}); queued on HTTPS/SSE Outbound fallback`;
      }
    } else if (strategy === 'auto') {
      chosenChannel = 'https-sse';
      note = 'Auto transport selected HTTPS/SSE Outbound (enable NATS broker URL to activate JetStream acceleration)';
    }

    this.store.db
      .prepare(
        `INSERT INTO agent_dispatch_queue (run_id, agent_id, target_tag, transport_channel, payload_ciphertext, status, created_at)
         VALUES (?, NULL, ?, ?, ?, 'PENDING', ?)`
      )
      .run(payload.runId, normalizedTag, chosenChannel, ciphertext, now);

    let notified = 0;
    for (const sub of this.sseSubscribers.values()) {
      if (sub.tags.has(normalizedTag) || sub.tags.has('*')) {
        try {
          sub.res.write(
            `event: dispatch\ndata: ${JSON.stringify({ runId: payload.runId, targetTag: normalizedTag, channel: chosenChannel })}\n\n`
          );
          notified += 1;
        } catch {
          this.sseSubscribers.delete(sub.agentId);
        }
      }
    }

    if (notified > 0 && chosenChannel === 'https-sse') {
      note = `Pushed instant SSE dispatch event to ${notified} connected on-prem agent(s)`;
    }

    return { channel: chosenChannel, note };
  }

  public createEnrollmentToken(params: {
    name: string;
    tags: string[];
    expiresHours?: number;
    createdBy: string;
  }): { record: AgentEnrollmentTokenRecord; rawTokenOnce: string } {
    const id = `enr_${crypto.randomBytes(6).toString('hex')}`;
    const rawToken = `cf_enroll_${generateSecureToken(24)}`;
    const prefix = rawToken.slice(0, 18);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + (params.expiresHours ?? 24) * 3600_000).toISOString();
    const cleanTags = params.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const finalTags = cleanTags.length > 0 ? cleanTags : ['default'];

    this.store.db
      .prepare(
        `INSERT INTO agent_enrollment_tokens (id, name, token_hash, token_prefix, tags_json, expires_at, used_at, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        id,
        params.name.trim(),
        sha256Hex(rawToken),
        prefix,
        JSON.stringify(finalTags),
        expiresAt,
        params.createdBy,
        now.toISOString()
      );

    return {
      rawTokenOnce: rawToken,
      record: {
        id,
        name: params.name.trim(),
        tokenPrefix: prefix,
        tags: finalTags,
        expiresAt,
        usedAt: null,
        createdBy: params.createdBy,
        createdAt: now.toISOString(),
      },
    };
  }

  public enrollAgent(params: {
    enrollmentToken: string;
    name?: string;
    osPlatform?: string;
    arch?: string;
    runnerVersion?: string;
    transportMode?: AgentTransportMode;
    maxConcurrentJobs?: number;
    clientCertFingerprint?: string | null;
  }): { agent: RemoteAgentRecord; agentTokenOnce: string; releasePublicKeyPem: string; releasePublicKeyId: string } {
    const tokenHash = sha256Hex(params.enrollmentToken.trim());
    const row = this.store.db
      .prepare('SELECT * FROM agent_enrollment_tokens WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;

    if (!row) {
      throw new Error('Invalid enrollment token');
    }
    if (row.used_at) {
      throw new Error('Enrollment token has already been used');
    }
    if (new Date(String(row.expires_at)).getTime() < Date.now()) {
      throw new Error('Enrollment token has expired');
    }

    const now = new Date().toISOString();
    const agentId = `agt_${crypto.randomBytes(6).toString('hex')}`;
    const rawAgentToken = `cf_agent_${generateSecureToken(28)}`;
    const prefix = rawAgentToken.slice(0, 16);
    const tags = JSON.parse(String(row.tags_json ?? '["default"]')) as string[];
    const agentName = (params.name?.trim() || String(row.name)).slice(0, 80);
    const osPlatform = String(params.osPlatform || 'linux').slice(0, 32);
    const arch = String(params.arch || 'x64').slice(0, 32);
    const runnerVersion = String(params.runnerVersion || '1.0.0').slice(0, 32);
    const transportMode: AgentTransportMode = params.transportMode === 'nats' ? 'nats' : 'https-sse';
    const maxConcurrentJobs = Math.max(1, Math.min(32, Math.round(Number(params.maxConcurrentJobs ?? 2) || 2)));
    const clientCertFingerprint = params.clientCertFingerprint
      ? normalizeCertFingerprint(params.clientCertFingerprint)
      : null;

    const consumeRes = this.store.db
      .prepare('UPDATE agent_enrollment_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(now, String(row.id));
    if (Number(consumeRes.changes) !== 1) {
      throw new Error('Enrollment token has already been used');
    }

    this.store.db
      .prepare(
        `INSERT INTO remote_agents (
           id, name, token_hash, token_prefix, tags_json, os_platform, arch, runner_version,
           transport_mode, status, max_concurrent_jobs, target_version, update_status,
           client_cert_fingerprint, mtls_verified, last_heartbeat_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ONLINE', ?, NULL, 'UP_TO_DATE', ?, ?, ?, ?)`
      )
      .run(
        agentId,
        agentName,
        sha256Hex(rawAgentToken),
        prefix,
        JSON.stringify(tags),
        osPlatform,
        arch,
        runnerVersion,
        transportMode,
        maxConcurrentJobs,
        clientCertFingerprint,
        clientCertFingerprint ? 1 : 0,
        now,
        now
      );

    const keyInfo = this.ed25519.getPublicKeyInfo();
    return {
      agentTokenOnce: rawAgentToken,
      releasePublicKeyPem: keyInfo.publicKeyPem,
      releasePublicKeyId: keyInfo.publicKeyId,
      agent: {
        id: agentId,
        name: agentName,
        tokenPrefix: prefix,
        tags,
        osPlatform,
        arch,
        runnerVersion,
        transportMode,
        status: 'ONLINE',
        maxConcurrentJobs,
        targetVersion: null,
        updateStatus: 'UP_TO_DATE',
        clientCertFingerprint,
        mtlsVerified: Boolean(clientCertFingerprint),
        lastHeartbeatAt: now,
        createdAt: now,
      },
    };
  }

  public authenticateAgentToken(rawToken: string): RemoteAgentRecord | null {
    if (!rawToken.startsWith('cf_agent_')) return null;
    const row = this.store.db
      .prepare('SELECT * FROM remote_agents WHERE token_hash = ?')
      .get(sha256Hex(rawToken)) as Record<string, unknown> | undefined;
    if (!row) return null;
    return mapAgentRow(row);
  }

  public markAgentMtlsVerified(agentId: string, verified: boolean, observedFingerprint?: string | null): void {
    if (observedFingerprint) {
      this.store.db
        .prepare('UPDATE remote_agents SET mtls_verified = ?, client_cert_fingerprint = COALESCE(client_cert_fingerprint, ?) WHERE id = ?')
        .run(verified ? 1 : 0, observedFingerprint, agentId);
    } else {
      this.store.db.prepare('UPDATE remote_agents SET mtls_verified = ? WHERE id = ?').run(verified ? 1 : 0, agentId);
    }
  }

  public recordHeartbeat(
    agentId: string,
    transportMode?: AgentTransportMode,
    runnerVersion?: string
  ): {
    maxConcurrentJobs: number;
    pendingUpdate: AgentReleaseManifestRecord | null;
    releasePublicKeyPem: string;
    releasePublicKeyId: string;
  } {
    const now = new Date().toISOString();
    if (transportMode && runnerVersion) {
      this.store.db
        .prepare(
          "UPDATE remote_agents SET status = 'ONLINE', transport_mode = ?, runner_version = ?, last_heartbeat_at = ? WHERE id = ?"
        )
        .run(transportMode, runnerVersion.slice(0, 32), now, agentId);
    } else if (transportMode) {
      this.store.db
        .prepare("UPDATE remote_agents SET status = 'ONLINE', transport_mode = ?, last_heartbeat_at = ? WHERE id = ?")
        .run(transportMode, now, agentId);
    } else {
      this.store.db
        .prepare("UPDATE remote_agents SET status = 'ONLINE', last_heartbeat_at = ? WHERE id = ?")
        .run(now, agentId);
    }

    const keyInfo = this.ed25519.getPublicKeyInfo();
    const agentRow = this.store.db.prepare('SELECT * FROM remote_agents WHERE id = ?').get(agentId) as
      | Record<string, unknown>
      | undefined;
    if (!agentRow) {
      return {
        maxConcurrentJobs: 2,
        pendingUpdate: null,
        releasePublicKeyPem: keyInfo.publicKeyPem,
        releasePublicKeyId: keyInfo.publicKeyId,
      };
    }
    const agent = mapAgentRow(agentRow);
    const pendingUpdate = this.findPendingUpdateForAgent(agent);
    return {
      maxConcurrentJobs: agent.maxConcurrentJobs,
      pendingUpdate,
      releasePublicKeyPem: keyInfo.publicKeyPem,
      releasePublicKeyId: keyInfo.publicKeyId,
    };
  }

  /**
   * Filters pending queue items directly in SQL by the agent's tags to eliminate
   * Head-of-Line Blocking when older queued runs target offline tags.
   */
  public findPendingForTags(
    tags: string[]
  ): { run_id: string; target_tag: string; payload_ciphertext: string } | null {
    const cleanTags = Array.from(new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean)));
    if (cleanTags.length === 0) return null;

    if (cleanTags.includes('*')) {
      const row = this.store.db
        .prepare(
          `SELECT run_id, target_tag, payload_ciphertext
           FROM agent_dispatch_queue
           WHERE status = 'PENDING'
           ORDER BY created_at ASC
           LIMIT 1`
        )
        .get() as { run_id: string; target_tag: string; payload_ciphertext: string } | undefined;
      return row ?? null;
    }

    const placeholders = cleanTags.map(() => '?').join(', ');
    const row = this.store.db
      .prepare(
        `SELECT run_id, target_tag, payload_ciphertext
         FROM agent_dispatch_queue
         WHERE status = 'PENDING'
           AND LOWER(target_tag) IN (${placeholders})
         ORDER BY created_at ASC
         LIMIT 1`
      )
      .get(...cleanTags) as { run_id: string; target_tag: string; payload_ciphertext: string } | undefined;

    return row ?? null;
  }

  public claimNextJob(agent: RemoteAgentRecord): RemoteDispatchPayload | null {
    this.recordHeartbeat(agent.id);
    const candidate = this.findPendingForTags(agent.tags);
    if (!candidate) return null;

    const now = new Date().toISOString();
    const res = this.store.db
      .prepare(
        `UPDATE agent_dispatch_queue
         SET status = 'CLAIMED', agent_id = ?, claimed_at = ?
         WHERE run_id = ? AND status = 'PENDING'`
      )
      .run(agent.id, now, candidate.run_id);

    if (Number(res.changes) !== 1) {
      return null;
    }

    this.store.db
      .prepare("UPDATE job_runs SET status = 'RUNNING', agent_id = ?, worker = ? WHERE id = ?")
      .run(agent.id, `agent:${agent.name}`, candidate.run_id);

    const plaintext = this.kms.decrypt(candidate.payload_ciphertext);
    return JSON.parse(plaintext) as RemoteDispatchPayload;
  }

  public markDispatchCompleted(runId: string): void {
    this.store.db
      .prepare("UPDATE agent_dispatch_queue SET status = 'COMPLETED' WHERE run_id = ?")
      .run(runId);
  }

  /**
   * Periodic Lease Expiry Watchdog: detects runs claimed by remote agents that crashed
   * or lost connectivity beyond `timeout_seconds + grace` or missed heartbeats,
   * marking the dispatch queue row expired so the executor can unlock FORBID_OVERLAP and retry/DLQ.
   */
  public findExpiredRemoteLeases(nowMs = Date.now()): ExpiredRemoteLease[] {
    const rows = this.store.db
      .prepare(
        `SELECT q.run_id, q.agent_id, q.claimed_at, r.job_id, j.timeout_seconds,
                a.name as agent_name, a.last_heartbeat_at
         FROM agent_dispatch_queue q
         JOIN job_runs r ON r.id = q.run_id
         JOIN jobs j ON j.id = r.job_id
         LEFT JOIN remote_agents a ON a.id = q.agent_id
         WHERE q.status = 'CLAIMED'
           AND r.status = 'RUNNING'`
      )
      .all() as Array<{
      run_id: string;
      agent_id: string | null;
      claimed_at: string | null;
      job_id: string;
      timeout_seconds: number;
      agent_name: string | null;
      last_heartbeat_at: string | null;
    }>;

    const expired: ExpiredRemoteLease[] = [];
    for (const row of rows) {
      const claimedMs = row.claimed_at ? new Date(row.claimed_at).getTime() : 0;
      const maxLeaseMs = (Math.max(10, Number(row.timeout_seconds || 30)) + LEASE_GRACE_SECONDS) * 1000;
      const leaseTimedOut = claimedMs > 0 && nowMs - claimedMs > maxLeaseMs;

      const lastHbMs = row.last_heartbeat_at ? new Date(row.last_heartbeat_at).getTime() : 0;
      const isSseConnected = row.agent_id ? this.sseSubscribers.has(row.agent_id) : false;
      const agentDead = !isSseConnected && lastHbMs > 0 && nowMs - lastHbMs > HEARTBEAT_LEASE_EXPIRY_MS;

      if (leaseTimedOut || agentDead) {
        const reason = leaseTimedOut
          ? `Remote agent lease expired after ${Math.round((nowMs - claimedMs) / 1000)}s (timeout ${row.timeout_seconds}s + ${LEASE_GRACE_SECONDS}s grace)`
          : `Remote agent "${row.agent_name ?? row.agent_id ?? 'unknown'}" lost heartbeat for >${Math.round(HEARTBEAT_LEASE_EXPIRY_MS / 1000)}s during execution`;
        expired.push({
          runId: row.run_id,
          jobId: row.job_id,
          agentId: row.agent_id,
          reason,
        });
      }
    }
    return expired;
  }

  public updateAgentConfig(
    agentId: string,
    patch: {
      maxConcurrentJobs?: number;
      targetVersion?: string | null;
      updateStatus?: string;
      clientCertFingerprint?: string | null;
    }
  ): RemoteAgentRecord | null {
    const existing = this.store.db.prepare('SELECT * FROM remote_agents WHERE id = ?').get(agentId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) return null;

    const current = mapAgentRow(existing);
    const maxConcurrentJobs =
      patch.maxConcurrentJobs !== undefined
        ? Math.max(1, Math.min(32, Math.round(patch.maxConcurrentJobs)))
        : current.maxConcurrentJobs;
    const targetVersion = patch.targetVersion !== undefined ? patch.targetVersion : current.targetVersion;
    const updateStatus = patch.updateStatus !== undefined ? patch.updateStatus : current.updateStatus;
    const clientCertFingerprint =
      patch.clientCertFingerprint !== undefined
        ? patch.clientCertFingerprint
          ? normalizeCertFingerprint(patch.clientCertFingerprint)
          : null
        : current.clientCertFingerprint;

    this.store.db
      .prepare(
        'UPDATE remote_agents SET max_concurrent_jobs = ?, target_version = ?, update_status = ?, client_cert_fingerprint = ? WHERE id = ?'
      )
      .run(maxConcurrentJobs, targetVersion, updateStatus, clientCertFingerprint, agentId);

    const updated = this.store.db.prepare('SELECT * FROM remote_agents WHERE id = ?').get(agentId) as Record<
      string,
      unknown
    >;
    return mapAgentRow(updated);
  }

  public publishReleaseManifest(params: {
    version: string;
    platform: 'windows' | 'macos' | 'linux' | 'all';
    arch: 'x64' | 'arm64' | 'all';
    downloadUrl: string;
    sha256: string;
    notes?: string;
    mandatory?: boolean;
    createdBy: string;
  }): AgentReleaseManifestRecord {
    const id = `rel_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const cleanSha = params.sha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanSha)) {
      throw new Error('Release manifest sha256 must be a valid 64-character hex digest');
    }
    const cleanVersion = params.version.trim();
    const canonical = buildManifestCanonicalPayload({
      version: cleanVersion,
      platform: params.platform,
      arch: params.arch,
      downloadUrl: params.downloadUrl,
      sha256: cleanSha,
      mandatory: Boolean(params.mandatory),
    });
    const signatureHex = hmacSha256Hex(this.getReleaseSigningKey(), canonical);
    const { signatureBase64: ed25519Signature, publicKeyId } = this.ed25519.signCanonicalPayload(canonical);

    this.store.db
      .prepare(
        `INSERT INTO agent_release_manifests (
           id, version, platform, arch, download_url, sha256, signature_hex, ed25519_signature, public_key_id,
           notes, mandatory, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        cleanVersion,
        params.platform,
        params.arch,
        params.downloadUrl.trim(),
        cleanSha,
        signatureHex,
        ed25519Signature,
        publicKeyId,
        (params.notes ?? '').trim(),
        params.mandatory ? 1 : 0,
        params.createdBy,
        createdAt
      );

    return {
      id,
      version: cleanVersion,
      platform: params.platform,
      arch: params.arch,
      downloadUrl: params.downloadUrl.trim(),
      sha256: cleanSha,
      signatureHex,
      ed25519Signature,
      publicKeyId,
      notes: (params.notes ?? '').trim(),
      mandatory: Boolean(params.mandatory),
      createdBy: params.createdBy,
      createdAt,
    };
  }

  public verifyReleaseManifestSignature(manifest: AgentReleaseManifestRecord): boolean {
    const canonical = buildManifestCanonicalPayload(manifest);
    if (manifest.ed25519Signature) {
      if (!this.ed25519.verifySignature(canonical, manifest.ed25519Signature)) {
        return false;
      }
    }
    const expected = hmacSha256Hex(this.getReleaseSigningKey(), canonical);
    const a = Buffer.from(manifest.signatureHex, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  public listReleaseManifests(): AgentReleaseManifestRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM agent_release_manifests ORDER BY created_at DESC LIMIT 30')
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapManifestRow);
  }

  public findPendingUpdateForAgent(agent: RemoteAgentRecord): AgentReleaseManifestRecord | null {
    const manifests = this.listReleaseManifests();
    const normalizedOs =
      agent.osPlatform === 'win32' ? 'windows' : agent.osPlatform === 'darwin' ? 'macos' : agent.osPlatform;

    const matching = manifests.filter((m) => {
      const osMatch = m.platform === 'all' || m.platform === normalizedOs;
      const archMatch = m.arch === 'all' || m.arch === agent.arch;
      if (!osMatch || !archMatch) return false;
      if (!this.verifyReleaseManifestSignature(m)) return false;
      if (agent.targetVersion) {
        return m.version === agent.targetVersion && compareSemver(m.version, agent.runnerVersion) > 0;
      }
      return compareSemver(m.version, agent.runnerVersion) > 0;
    });

    return matching[0] ?? null;
  }

  public listAgents(): RemoteAgentRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM remote_agents ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    const nowMs = Date.now();
    return rows.map((row) => {
      const mapped = mapAgentRow(row);
      const lastMs = mapped.lastHeartbeatAt ? new Date(mapped.lastHeartbeatAt).getTime() : 0;
      const isConnectedSse = this.sseSubscribers.has(mapped.id);
      const online = isConnectedSse || (lastMs > 0 && nowMs - lastMs < AGENT_OFFLINE_THRESHOLD_MS);
      const pending = this.findPendingUpdateForAgent(mapped);
      return {
        ...mapped,
        status: online ? 'ONLINE' : 'OFFLINE',
        updateStatus:
          mapped.updateStatus === 'UPDATING' || mapped.updateStatus === 'ROLLBACK'
            ? mapped.updateStatus
            : pending
              ? `UPDATE_AVAILABLE:${pending.version}`
              : 'UP_TO_DATE',
      };
    });
  }

  public listEnrollmentTokens(): AgentEnrollmentTokenRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM agent_enrollment_tokens ORDER BY created_at DESC LIMIT 20')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      tokenPrefix: String(r.token_prefix),
      tags: JSON.parse(String(r.tags_json ?? '[]')) as string[],
      expiresAt: String(r.expires_at),
      usedAt: r.used_at ? String(r.used_at) : null,
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
    }));
  }

  public revokeAgent(agentId: string): boolean {
    const sub = this.sseSubscribers.get(agentId);
    if (sub) {
      try {
        sub.res.end();
      } catch {
        // ignore
      }
      this.sseSubscribers.delete(agentId);
    }
    const res = this.store.db.prepare('DELETE FROM remote_agents WHERE id = ?').run(agentId);
    return Number(res.changes) > 0;
  }
}

function mapAgentRow(row: Record<string, unknown>): RemoteAgentRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    tokenPrefix: String(row.token_prefix),
    tags: JSON.parse(String(row.tags_json ?? '[]')) as string[],
    osPlatform: String(row.os_platform ?? 'linux'),
    arch: String(row.arch ?? 'x64'),
    runnerVersion: String(row.runner_version ?? '1.0.0'),
    transportMode: row.transport_mode === 'nats' ? 'nats' : 'https-sse',
    status: row.status === 'ONLINE' ? 'ONLINE' : 'OFFLINE',
    maxConcurrentJobs: Math.max(1, Number(row.max_concurrent_jobs ?? 2)),
    targetVersion: row.target_version ? String(row.target_version) : null,
    updateStatus: String(row.update_status ?? 'UP_TO_DATE'),
    clientCertFingerprint: row.client_cert_fingerprint ? String(row.client_cert_fingerprint) : null,
    mtlsVerified: Boolean(row.mtls_verified),
    lastHeartbeatAt: row.last_heartbeat_at ? String(row.last_heartbeat_at) : null,
    createdAt: String(row.created_at),
  };
}

function mapManifestRow(row: Record<string, unknown>): AgentReleaseManifestRecord {
  return {
    id: String(row.id),
    version: String(row.version),
    platform: (row.platform === 'windows' || row.platform === 'macos' || row.platform === 'linux'
      ? row.platform
      : 'all') as AgentReleaseManifestRecord['platform'],
    arch: (row.arch === 'x64' || row.arch === 'arm64' ? row.arch : 'all') as AgentReleaseManifestRecord['arch'],
    downloadUrl: String(row.download_url),
    sha256: String(row.sha256),
    signatureHex: String(row.signature_hex),
    ed25519Signature: row.ed25519_signature ? String(row.ed25519_signature) : null,
    publicKeyId: row.public_key_id ? String(row.public_key_id) : null,
    notes: String(row.notes ?? ''),
    mandatory: Boolean(row.mandatory),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
  };
}
