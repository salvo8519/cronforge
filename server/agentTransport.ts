import crypto from 'node:crypto';
import type { Response } from 'express';
import { connect, type NatsConnection, StringCodec } from 'nats';
import { generateSecureToken, hmacSha256Hex, sha256Hex } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import {
  DEFAULT_AGENT_MTLS_POLICY,
  Ed25519ReleaseSigner,
  normalizeCertFingerprint,
} from './ed25519.js';
import type { KmsService } from './kms.js';
import { logger } from './logger.js';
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
  const pa = a
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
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

  public async getMtlsPolicy(): Promise<AgentMtlsPolicyConfig> {
    const raw = await this.store.getSetting<Partial<AgentMtlsPolicyConfig>>(
      'agent_mtls_policy',
      DEFAULT_AGENT_MTLS_POLICY
    );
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

  public async updateMtlsPolicy(patch: Partial<AgentMtlsPolicyConfig>): Promise<AgentMtlsPolicyConfig> {
    const current = await this.getMtlsPolicy();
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
      trustProxyHeader:
        patch.trustProxyHeader !== undefined ? Boolean(patch.trustProxyHeader) : current.trustProxyHeader,
      proxyCertHeader:
        patch.proxyCertHeader !== undefined && patch.proxyCertHeader.trim()
          ? patch.proxyCertHeader.trim().toLowerCase()
          : current.proxyCertHeader,
    };
    await this.store.setSetting('agent_mtls_policy', next);
    return next;
  }

  private getReleaseSigningKey(): string {
    return (
      process.env.CRONFORGE_RELEASE_SIGNING_KEY?.trim() ||
      crypto.createHmac('sha256', this.store.kmsConfig.masterKey).update('cronforge-fleet-release-v1').digest('hex')
    );
  }

  public async getWorkerConfig(): Promise<WorkerQueueConfig> {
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
    const cfg = await this.getWorkerConfig();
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
      } catch (err) {
        logger.debug({ err, agentId: sub.agentId }, 'Error closing agent SSE stream');
      }
    }
    this.sseSubscribers.clear();
    if (this.natsConn) {
      try {
        await this.natsConn.close();
      } catch (err) {
        logger.debug({ err }, 'Error closing agent transport NATS connection');
      }
      this.natsConn = null;
    }
  }

  public async getStatus(): Promise<AgentTransportStatus> {
    const cfg = await this.getWorkerConfig();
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

  public async registerSseSubscriber(agentId: string, tags: string[], res: Response): Promise<() => void> {
    this.sseSubscribers.set(agentId, {
      agentId,
      tags: new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean)),
      res,
    });
    await this.recordHeartbeat(agentId, 'https-sse');

    const pending = await this.findPendingForTags(tags);
    if (pending) {
      try {
        res.write(
          `event: dispatch\ndata: ${JSON.stringify({ runId: pending.runId, targetTag: pending.targetTag })}\n\n`
        );
      } catch (err) {
        logger.debug({ err, agentId }, 'Failed writing initial dispatch event to agent SSE subscriber');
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
    const cfg = await this.getWorkerConfig();
    const strategy: AgentTransportStrategy = cfg.agentTransport || 'auto';
    const normalizedTag = targetTag.trim().toLowerCase();
    const now = new Date();
    const nowIso = now.toISOString();
    const { ciphertext } = await this.kms.encrypt(JSON.stringify(payload));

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
                queuedAt: nowIso,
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

    await this.store.repos.operations.enqueueAgentDispatch({
      runId: payload.runId,
      agentId: null,
      targetTag: normalizedTag,
      transportChannel: chosenChannel,
      payloadCiphertext: ciphertext,
      status: 'PENDING',
      createdAt: now,
    });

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

  public async createEnrollmentToken(params: {
    name: string;
    tags: string[];
    expiresHours?: number;
    createdBy: string;
  }): Promise<{ record: AgentEnrollmentTokenRecord; rawTokenOnce: string }> {
    const id = `enr_${crypto.randomBytes(6).toString('hex')}`;
    const rawToken = `cf_enroll_${generateSecureToken(24)}`;
    const prefix = rawToken.slice(0, 18);
    const now = new Date();
    const expiresAtDate = new Date(now.getTime() + (params.expiresHours ?? 24) * 3600_000);
    const cleanTags = params.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const finalTags = cleanTags.length > 0 ? cleanTags : ['default'];

    await this.store.repos.operations.createEnrollmentToken({
      id,
      name: params.name.trim(),
      tokenHash: sha256Hex(rawToken),
      tokenPrefix: prefix,
      tagsJson: JSON.stringify(finalTags),
      expiresAt: expiresAtDate,
      usedAt: null,
      createdBy: params.createdBy,
      createdAt: now,
    });

    return {
      rawTokenOnce: rawToken,
      record: {
        id,
        name: params.name.trim(),
        tokenPrefix: prefix,
        tags: finalTags,
        expiresAt: expiresAtDate.toISOString(),
        usedAt: null,
        createdBy: params.createdBy,
        createdAt: now.toISOString(),
      },
    };
  }

  public async enrollAgent(params: {
    enrollmentToken: string;
    name?: string;
    osPlatform?: string;
    arch?: string;
    runnerVersion?: string;
    transportMode?: AgentTransportMode;
    maxConcurrentJobs?: number;
    clientCertFingerprint?: string | null;
  }): Promise<{
    agent: RemoteAgentRecord;
    agentTokenOnce: string;
    releasePublicKeyPem: string;
    releasePublicKeyId: string;
  }> {
    const tokenHash = sha256Hex(params.enrollmentToken.trim());
    const row = await this.store.repos.operations.getEnrollmentTokenByHash(tokenHash);

    if (!row) {
      throw new Error('Invalid enrollment token');
    }
    if (row.usedAt) {
      throw new Error('Enrollment token has already been used');
    }
    if (new Date(row.expiresAt).getTime() < Date.now()) {
      throw new Error('Enrollment token has expired');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const agentId = `agt_${crypto.randomBytes(6).toString('hex')}`;
    const rawAgentToken = `cf_agent_${generateSecureToken(28)}`;
    const prefix = rawAgentToken.slice(0, 16);
    const tags = JSON.parse(row.tagsJson || '["default"]') as string[];
    const agentName = (params.name?.trim() || row.name).slice(0, 80);
    const osPlatform = String(params.osPlatform || 'linux').slice(0, 32);
    const arch = String(params.arch || 'x64').slice(0, 32);
    const runnerVersion = String(params.runnerVersion || '1.0.0').slice(0, 32);
    const transportMode: AgentTransportMode = params.transportMode === 'nats' ? 'nats' : 'https-sse';
    const maxConcurrentJobs = Math.max(1, Math.min(32, Math.round(Number(params.maxConcurrentJobs ?? 2) || 2)));
    const clientCertFingerprint = params.clientCertFingerprint
      ? normalizeCertFingerprint(params.clientCertFingerprint)
      : null;

    const consumed = await this.store.repos.operations.consumeEnrollmentToken(row.id, now);
    if (!consumed) {
      throw new Error('Enrollment token has already been used');
    }

    await this.store.repos.operations.createRemoteAgent({
      id: agentId,
      name: agentName,
      tokenHash: sha256Hex(rawAgentToken),
      tokenPrefix: prefix,
      tagsJson: JSON.stringify(tags),
      osPlatform,
      arch,
      runnerVersion,
      transportMode,
      status: 'ONLINE',
      maxConcurrentJobs,
      targetVersion: null,
      updateStatus: 'UP_TO_DATE',
      clientCertFingerprint,
      mtlsVerified: clientCertFingerprint ? 1 : 0,
      lastHeartbeatAt: now,
      createdAt: now,
    });

    const keyInfo = await this.ed25519.getPublicKeyInfo();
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
        lastHeartbeatAt: nowIso,
        createdAt: nowIso,
      },
    };
  }

  public async authenticateAgentToken(rawToken: string): Promise<RemoteAgentRecord | null> {
    if (!rawToken.startsWith('cf_agent_')) return null;
    const row = await this.store.repos.operations.getRemoteAgentByTokenHash(sha256Hex(rawToken));
    if (!row) return null;
    return mapAgentRepoRow(row);
  }

  public async markAgentMtlsVerified(
    agentId: string,
    verified: boolean,
    observedFingerprint?: string | null
  ): Promise<void> {
    const existing = await this.store.repos.operations.getRemoteAgentById(agentId);
    if (!existing) return;
    await this.store.repos.operations.updateRemoteAgent(agentId, {
      mtlsVerified: verified ? 1 : 0,
      ...(observedFingerprint && !existing.clientCertFingerprint ? { clientCertFingerprint: observedFingerprint } : {}),
    });
  }

  public async recordHeartbeat(
    agentId: string,
    transportMode?: AgentTransportMode,
    runnerVersion?: string
  ): Promise<{
    maxConcurrentJobs: number;
    pendingUpdate: AgentReleaseManifestRecord | null;
    releasePublicKeyPem: string;
    releasePublicKeyId: string;
  }> {
    const now = new Date();
    const patch: {
      status: string;
      lastHeartbeatAt: Date;
      transportMode?: string;
      runnerVersion?: string;
    } = {
      status: 'ONLINE',
      lastHeartbeatAt: now,
    };
    if (transportMode) patch.transportMode = transportMode;
    if (runnerVersion) patch.runnerVersion = runnerVersion.slice(0, 32);

    await this.store.repos.operations.updateRemoteAgent(agentId, patch);

    const [keyInfo, agentRow] = await Promise.all([
      this.ed25519.getPublicKeyInfo(),
      this.store.repos.operations.getRemoteAgentById(agentId),
    ]);

    if (!agentRow) {
      return {
        maxConcurrentJobs: 2,
        pendingUpdate: null,
        releasePublicKeyPem: keyInfo.publicKeyPem,
        releasePublicKeyId: keyInfo.publicKeyId,
      };
    }

    const agent = mapAgentRepoRow(agentRow);
    const pendingUpdate = await this.findPendingUpdateForAgent(agent);
    return {
      maxConcurrentJobs: agent.maxConcurrentJobs,
      pendingUpdate,
      releasePublicKeyPem: keyInfo.publicKeyPem,
      releasePublicKeyId: keyInfo.publicKeyId,
    };
  }

  /**
   * Filters pending queue items directly in PostgreSQL by the agent's tags to eliminate
   * Head-of-Line Blocking when older queued runs target offline tags.
   */
  public async findPendingForTags(
    tags: string[]
  ): Promise<{ runId: string; targetTag: string; payloadCiphertext: string } | null> {
    return this.store.repos.operations.findPendingDispatchForTags(tags);
  }

  public async claimNextJob(agent: RemoteAgentRecord): Promise<RemoteDispatchPayload | null> {
    await this.recordHeartbeat(agent.id);
    const candidate = await this.findPendingForTags(agent.tags);
    if (!candidate) return null;

    const claimed = await this.store.repos.operations.claimDispatchByRunId(candidate.runId, agent.id, new Date());
    if (!claimed) {
      return null;
    }

    await this.store.repos.jobs.updateRun(candidate.runId, {
      status: 'RUNNING',
      agentId: agent.id,
      worker: `agent:${agent.name}`,
    });

    const plaintext = await this.kms.decrypt(candidate.payloadCiphertext);
    return JSON.parse(plaintext) as RemoteDispatchPayload;
  }

  public async markDispatchCompleted(runId: string): Promise<void> {
    await this.store.repos.operations.updateAgentDispatchStatus(runId, 'COMPLETED');
  }

  /**
   * Periodic Lease Expiry Watchdog: detects runs claimed by remote agents that crashed
   * or lost connectivity beyond `timeout_seconds + grace` or missed heartbeats,
   * returning expired leases so the executor can unlock FORBID_OVERLAP and retry/DLQ.
   */
  public async findExpiredRemoteLeases(nowMs = Date.now()): Promise<ExpiredRemoteLease[]> {
    const rows = await this.store.repos.operations.listActiveClaimedDispatchesForWatchdog();
    const expired: ExpiredRemoteLease[] = [];

    for (const row of rows) {
      const claimedMs = row.claimedAt ? new Date(row.claimedAt).getTime() : 0;
      const maxLeaseMs = (Math.max(10, Number(row.timeoutSeconds || 30)) + LEASE_GRACE_SECONDS) * 1000;
      const leaseTimedOut = claimedMs > 0 && nowMs - claimedMs > maxLeaseMs;

      const lastHbMs = row.lastHeartbeatAt ? new Date(row.lastHeartbeatAt).getTime() : 0;
      const isSseConnected = row.agentId ? this.sseSubscribers.has(row.agentId) : false;
      const agentDead = !isSseConnected && lastHbMs > 0 && nowMs - lastHbMs > HEARTBEAT_LEASE_EXPIRY_MS;

      if (leaseTimedOut || agentDead) {
        const reason = leaseTimedOut
          ? `Remote agent lease expired after ${Math.round((nowMs - claimedMs) / 1000)}s (timeout ${row.timeoutSeconds}s + ${LEASE_GRACE_SECONDS}s grace)`
          : `Remote agent "${row.agentName ?? row.agentId ?? 'unknown'}" lost heartbeat for >${Math.round(HEARTBEAT_LEASE_EXPIRY_MS / 1000)}s during execution`;
        expired.push({
          runId: row.runId,
          jobId: row.jobId,
          agentId: row.agentId,
          reason,
        });
      }
    }
    return expired;
  }

  public async updateAgentConfig(
    agentId: string,
    patch: {
      maxConcurrentJobs?: number;
      targetVersion?: string | null;
      updateStatus?: string;
      clientCertFingerprint?: string | null;
    }
  ): Promise<RemoteAgentRecord | null> {
    const existing = await this.store.repos.operations.getRemoteAgentById(agentId);
    if (!existing) return null;

    const current = mapAgentRepoRow(existing);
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

    await this.store.repos.operations.updateRemoteAgent(agentId, {
      maxConcurrentJobs,
      targetVersion,
      updateStatus,
      clientCertFingerprint,
    });

    const updated = await this.store.repos.operations.getRemoteAgentById(agentId);
    return updated ? mapAgentRepoRow(updated) : null;
  }

  public async publishReleaseManifest(params: {
    version: string;
    platform: 'windows' | 'macos' | 'linux' | 'all';
    arch: 'x64' | 'arm64' | 'all';
    downloadUrl: string;
    sha256: string;
    notes?: string;
    mandatory?: boolean;
    createdBy: string;
  }): Promise<AgentReleaseManifestRecord> {
    const id = `rel_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();
    const createdAt = now.toISOString();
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
    const { signatureBase64: ed25519Signature, publicKeyId } = await this.ed25519.signCanonicalPayload(canonical);

    await this.store.repos.operations.createReleaseManifest({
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
      mandatory: params.mandatory ? 1 : 0,
      createdBy: params.createdBy,
      createdAt: now,
    });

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

  public async verifyReleaseManifestSignature(manifest: AgentReleaseManifestRecord): Promise<boolean> {
    const canonical = buildManifestCanonicalPayload(manifest);
    if (manifest.ed25519Signature) {
      if (!(await this.ed25519.verifySignature(canonical, manifest.ed25519Signature))) {
        return false;
      }
    }
    const expected = hmacSha256Hex(this.getReleaseSigningKey(), canonical);
    const a = Buffer.from(manifest.signatureHex, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  public async listReleaseManifests(): Promise<AgentReleaseManifestRecord[]> {
    const rows = await this.store.repos.operations.listReleaseManifests();
    return rows.slice(0, 30).map(mapManifestRepoRow);
  }

  public async findPendingUpdateForAgent(agent: RemoteAgentRecord): Promise<AgentReleaseManifestRecord | null> {
    const manifests = await this.listReleaseManifests();
    const normalizedOs =
      agent.osPlatform === 'win32' ? 'windows' : agent.osPlatform === 'darwin' ? 'macos' : agent.osPlatform;

    for (const m of manifests) {
      const osMatch = m.platform === 'all' || m.platform === normalizedOs;
      const archMatch = m.arch === 'all' || m.arch === agent.arch;
      if (!osMatch || !archMatch) continue;
      if (!(await this.verifyReleaseManifestSignature(m))) continue;
      if (agent.targetVersion) {
        if (m.version === agent.targetVersion && compareSemver(m.version, agent.runnerVersion) > 0) {
          return m;
        }
      } else if (compareSemver(m.version, agent.runnerVersion) > 0) {
        return m;
      }
    }

    return null;
  }

  public async listAgents(): Promise<RemoteAgentRecord[]> {
    const rows = await this.store.repos.operations.listRemoteAgents();
    const nowMs = Date.now();
    const out: RemoteAgentRecord[] = [];
    for (const row of rows) {
      const mapped = mapAgentRepoRow(row);
      const lastMs = mapped.lastHeartbeatAt ? new Date(mapped.lastHeartbeatAt).getTime() : 0;
      const isConnectedSse = this.sseSubscribers.has(mapped.id);
      const online = isConnectedSse || (lastMs > 0 && nowMs - lastMs < AGENT_OFFLINE_THRESHOLD_MS);
      const pending = await this.findPendingUpdateForAgent(mapped);
      out.push({
        ...mapped,
        status: online ? 'ONLINE' : 'OFFLINE',
        updateStatus:
          mapped.updateStatus === 'UPDATING' || mapped.updateStatus === 'ROLLBACK'
            ? mapped.updateStatus
            : pending
              ? `UPDATE_AVAILABLE:${pending.version}`
              : 'UP_TO_DATE',
      });
    }
    return out;
  }

  public async listEnrollmentTokens(): Promise<AgentEnrollmentTokenRecord[]> {
    const rows = await this.store.repos.operations.listEnrollmentTokens();
    return rows.slice(0, 20).map((r) => ({
      id: r.id,
      name: r.name,
      tokenPrefix: r.tokenPrefix,
      tags: JSON.parse(r.tagsJson || '[]') as string[],
      expiresAt: r.expiresAt,
      usedAt: r.usedAt,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    }));
  }

  public async revokeAgent(agentId: string): Promise<boolean> {
    const sub = this.sseSubscribers.get(agentId);
    if (sub) {
      try {
        sub.res.end();
      } catch (err) {
        logger.debug({ err, agentId }, 'Error closing revoked agent SSE stream');
      }
      this.sseSubscribers.delete(agentId);
    }
    return this.store.repos.operations.deleteRemoteAgent(agentId);
  }
}

function mapAgentRepoRow(row: {
  id: string;
  name: string;
  tokenPrefix: string;
  tagsJson: string;
  osPlatform: string;
  arch: string;
  runnerVersion: string;
  transportMode: string;
  status: string;
  maxConcurrentJobs: number;
  targetVersion: string | null;
  updateStatus: string;
  clientCertFingerprint: string | null;
  mtlsVerified: number;
  lastHeartbeatAt: string | null;
  createdAt: string;
}): RemoteAgentRecord {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    tags: JSON.parse(row.tagsJson || '[]') as string[],
    osPlatform: row.osPlatform || 'linux',
    arch: row.arch || 'x64',
    runnerVersion: row.runnerVersion || '1.0.0',
    transportMode: row.transportMode === 'nats' ? 'nats' : 'https-sse',
    status: row.status === 'ONLINE' ? 'ONLINE' : 'OFFLINE',
    maxConcurrentJobs: Math.max(1, Number(row.maxConcurrentJobs ?? 2)),
    targetVersion: row.targetVersion,
    updateStatus: row.updateStatus || 'UP_TO_DATE',
    clientCertFingerprint: row.clientCertFingerprint,
    mtlsVerified: Boolean(row.mtlsVerified),
    lastHeartbeatAt: row.lastHeartbeatAt,
    createdAt: row.createdAt,
  };
}

function mapManifestRepoRow(row: {
  id: string;
  version: string;
  platform: string;
  arch: string;
  downloadUrl: string;
  sha256: string;
  signatureHex: string;
  ed25519Signature: string | null;
  publicKeyId: string | null;
  notes: string;
  mandatory: number;
  createdBy: string;
  createdAt: string;
}): AgentReleaseManifestRecord {
  return {
    id: row.id,
    version: row.version,
    platform: (row.platform === 'windows' || row.platform === 'macos' || row.platform === 'linux'
      ? row.platform
      : 'all') as AgentReleaseManifestRecord['platform'],
    arch: (row.arch === 'x64' || row.arch === 'arm64' ? row.arch : 'all') as AgentReleaseManifestRecord['arch'],
    downloadUrl: row.downloadUrl,
    sha256: row.sha256,
    signatureHex: row.signatureHex,
    ed25519Signature: row.ed25519Signature,
    publicKeyId: row.publicKeyId,
    notes: row.notes || '',
    mandatory: Boolean(row.mandatory),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}
