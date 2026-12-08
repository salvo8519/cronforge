#!/usr/bin/env node
/**
 * CronForge Remote On-Prem Agent Worker (Linux / macOS / Windows)
 *
 * Connects outbound to CronForge Control Plane via:
 *   1. NATS JetStream Durable Pull Consumer with explicit ack/nak (highest throughput)
 *   2. HTTPS + Server-Sent Events (SSE) Outbound (port 443 only, firewall-friendly)
 *
 * Includes:
 *   - Configurable concurrency semaphore (--max-concurrency / CRONFORGE_AGENT_MAX_CONCURRENCY)
 *   - Signed fleet auto-update SHA-256 verification & rollback status reporting
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { AckPolicy, connect, DeliverPolicy } from 'nats';
import { redactSecrets } from '../server/crypto.js';
import { verifyEd25519SignatureOffline } from '../server/ed25519.js';
import { executeNativeConnector, isNativeConnectorRuntime } from '../server/nativeConnectors.js';
import { validateAllowedMountPaths, validateContainerImageName } from '../server/security.js';
import { buildManifestCanonicalPayload, type RemoteDispatchPayload } from '../server/agentTransport.js';
import type { AgentReleaseManifestRecord } from '../server/types.js';
import { CRONFORGE_VERSION } from '../server/version.js';

const AGENT_RUNNER_VERSION = process.env.CRONFORGE_AGENT_VERSION || CRONFORGE_VERSION;

interface AgentCliOptions {
  serverUrl: string;
  enrollToken?: string;
  agentToken?: string;
  name?: string;
  natsUrl?: string;
  streamName: string;
  maxConcurrency: number;
  autoUpdate: boolean;
  releasePublicKeyPem?: string;
  once?: boolean;
}

/**
 * Lightweight bounded concurrency semaphore preventing agent host CPU/RAM exhaustion
 * during bursts of remote dispatch notifications.
 */
export class ConcurrencySemaphore {
  private active = 0;
  private limit: number;

  constructor(maxConcurrency: number) {
    this.limit = Math.max(1, Math.min(32, Math.round(maxConcurrency)));
  }

  public setLimit(nextLimit: number): void {
    this.limit = Math.max(1, Math.min(32, Math.round(nextLimit)));
  }

  public getLimit(): number {
    return this.limit;
  }

  public getActiveCount(): number {
    return this.active;
  }

  public tryAcquire(): boolean {
    if (this.active >= this.limit) return false;
    this.active += 1;
    return true;
  }

  public release(): void {
    this.active = Math.max(0, this.active - 1);
  }
}

function parseArgs(argv: string[]): AgentCliOptions {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        map.set(key, next);
        i++;
      } else {
        map.set(key, 'true');
      }
    }
  }
  const maxConcRaw = Number(map.get('max-concurrency') || process.env.CRONFORGE_AGENT_MAX_CONCURRENCY || 2);
  return {
    serverUrl: (map.get('server') || process.env.CRONFORGE_SERVER_URL || 'http://127.0.0.1:3000').replace(/\/+$/, ''),
    enrollToken: map.get('enroll-token') || process.env.CRONFORGE_ENROLL_TOKEN,
    agentToken: map.get('token') || process.env.CRONFORGE_AGENT_TOKEN,
    name: map.get('name') || process.env.CRONFORGE_AGENT_NAME || os.hostname(),
    natsUrl: map.get('nats-url') || process.env.NATS_URL,
    streamName: map.get('stream') || process.env.NATS_STREAM || 'CRONFORGE_JOBS',
    maxConcurrency: Number.isFinite(maxConcRaw) ? Math.max(1, Math.min(32, Math.round(maxConcRaw))) : 2,
    autoUpdate: map.get('auto-update') === 'true' || process.env.CRONFORGE_AGENT_AUTO_UPDATE === '1',
    releasePublicKeyPem: (map.get('release-public-key') || process.env.CRONFORGE_RELEASE_PUBLIC_KEY_PEM || '').replace(
      /\\n/g,
      '\n'
    ) || undefined,
    once: map.get('once') === 'true',
  };
}

function hasContainerEngine(): 'docker' | 'podman' | null {
  for (const bin of ['docker', 'podman'] as const) {
    const res = spawnSync(bin, ['info'], { shell: false, timeout: 1200, stdio: 'ignore' });
    if (!res.error && res.status === 0) return bin;
  }
  return null;
}

export async function verifyAndStageSignedUpdate(
  serverUrl: string,
  agentToken: string,
  manifest: AgentReleaseManifestRecord,
  pinnedPublicKeyPem?: string | null
): Promise<{ staged: boolean; error?: string; stagedPath?: string }> {
  const reportStatus = async (status: string, version?: string) => {
    await fetch(`${serverUrl}/api/v1/agents/update-status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${agentToken}`,
      },
      body: JSON.stringify({ updateStatus: status, runnerVersion: version }),
    }).catch(() => {});
  };

  await reportStatus('UPDATING');
  try {
    // 1. Offline asymmetric Ed25519 verification against pinned Control Plane public key
    if (pinnedPublicKeyPem) {
      if (!manifest.ed25519Signature) {
        throw new Error('Release manifest is missing required Ed25519 asymmetric signature');
      }
      const canonical = buildManifestCanonicalPayload(manifest);
      const offlineValid = verifyEd25519SignatureOffline(canonical, manifest.ed25519Signature, pinnedPublicKeyPem);
      if (!offlineValid) {
        throw new Error('Offline Ed25519 signature verification failed against pinned public key');
      }
    }

    // 2. Online Control Plane verification cross-check
    const verifyResp = await fetch(`${serverUrl}/api/v1/agents/releases/${manifest.id}/verify`, {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    if (!verifyResp.ok) {
      throw new Error(`Manifest signature verification rejected (HTTP ${verifyResp.status})`);
    }
    const verifyJson = (await verifyResp.json()) as { data?: { valid?: boolean } };
    if (!verifyJson.data?.valid) {
      throw new Error('Release manifest cryptographic signature is invalid');
    }

    const dlResp = await fetch(manifest.downloadUrl);
    if (!dlResp.ok) {
      throw new Error(`Failed to download release artifact (HTTP ${dlResp.status})`);
    }
    const arrayBuf = await dlResp.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    const actualSha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
    if (actualSha256 !== manifest.sha256.toLowerCase()) {
      throw new Error(`SHA-256 checksum mismatch: expected ${manifest.sha256}, got ${actualSha256}`);
    }

    const stageDir = path.join(os.tmpdir(), 'cronforge-agent-updates');
    await fsp.mkdir(stageDir, { recursive: true });
    const stagedPath = path.join(stageDir, `cronforge-agent-${manifest.version.replace(/[^a-zA-Z0-9._-]/g, '_')}.pkg`);
    await fsp.writeFile(stagedPath, buf, { mode: 0o600 });
    await reportStatus(`STAGED:${manifest.version}`);
    return { staged: true, stagedPath };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Auto-update verification failed';
    await reportStatus('ROLLBACK');
    return { staged: false, error: message };
  }
}

export async function executeRemotePayload(
  serverUrl: string,
  agentToken: string,
  job: RemoteDispatchPayload
): Promise<void> {
  const startedMs = Date.now();
  const runDir = await fsp.mkdtemp(path.join(os.tmpdir(), `cf-agent-${job.runId}-`));
  const logBuffer: Array<{ stream: 'stdout' | 'stderr' | 'system'; line: string }> = [];

  const flushLogs = async () => {
    if (logBuffer.length === 0) return;
    const batch = logBuffer.splice(0, logBuffer.length);
    await fetch(`${serverUrl}/api/v1/agents/runs/${job.runId}/logs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${agentToken}`,
      },
      body: JSON.stringify({ entries: batch }),
    }).catch(() => {});
  };

  const pushLog = (stream: 'stdout' | 'stderr' | 'system', line: string) => {
    logBuffer.push({ stream, line: redactSecrets(line, job.redactValues) });
  };

  let executionMode: 'remote-agent' | 'docker-ephemeral' | 'local-sandbox' | 'native-connector' = 'remote-agent';
  let fallbackReason: string | null = null;

  try {
    if (isNativeConnectorRuntime(job.runtime)) {
      executionMode = 'native-connector';
      pushLog('system', `[Remote Agent] Running async native connector (${job.runtime})`);
      const nativeRes = await executeNativeConnector({
        runtime: job.runtime,
        scriptBody: job.scriptBody,
        env: job.env,
        mounts: job.mounts,
        runDir,
        dryRun: job.dryRun,
        timeoutSeconds: job.timeoutSeconds,
        log: pushLog,
      });
      await flushLogs();
      const durationMs = Math.max(1, Date.now() - startedMs);
      await fetch(`${serverUrl}/api/v1/agents/runs/${job.runId}/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${agentToken}`,
        },
        body: JSON.stringify({
          status: nativeRes.status,
          exitCode: nativeRes.exitCode,
          durationMs,
          executionMode,
          fallbackReason: null,
          errorMessage: nativeRes.errorMessage,
        }),
      });
      return;
    }

    const runtimeMap: Record<string, { bin: string; ext: string; args: (p: string) => string[] }> = {
      bash: { bin: 'bash', ext: 'sh', args: (p) => [p] },
      python3: { bin: 'python3', ext: 'py', args: (p) => [p] },
      node: { bin: 'node', ext: 'mjs', args: (p) => [p] },
      powershell: {
        bin: process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
        ext: 'ps1',
        args: (p) => ['-NoProfile', '-NonInteractive', '-File', p],
      },
    };
    const rt = runtimeMap[job.runtime] ?? runtimeMap.bash;
    const scriptPath = path.join(runDir, `script.${rt.ext}`);
    await fsp.writeFile(scriptPath, job.scriptBody, { encoding: 'utf8', mode: 0o700 });

    let bin = rt.bin;
    let args = rt.args(scriptPath);
    if (job.isolationMode === 'docker') {
      const engine = hasContainerEngine();
      if (engine) {
        executionMode = 'docker-ephemeral';
        const image = validateContainerImageName(
          job.containerImage || (job.runtime === 'python3' ? 'python:3.12-slim' : 'alpine:3.20')
        );
        const safeMounts = job.mounts.map((m) => {
          const v = validateAllowedMountPaths(m.hostPath, m.containerPath);
          return { ...v, accessMode: m.accessMode === 'rw' ? 'rw' : 'ro' };
        });
        bin = engine;
        args = [
          'run',
          '--rm',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges:true',
          '--pids-limit=128',
          '--tmpfs',
          '/tmp:rw,noexec,nosuid,size=64m',
          '--memory',
          `${job.memoryLimitMb}m`,
          '--cpus',
          String(job.cpuLimit),
          '--network',
          job.networkMode,
          '-v',
          `${scriptPath}:/workspace/script.${rt.ext}:ro`,
          ...safeMounts.flatMap((m) => ['-v', `${m.hostPath}:${m.containerPath}:${m.accessMode}`]),
          ...Object.entries(job.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
          image,
          rt.bin,
          `/workspace/script.${rt.ext}`,
        ];
        pushLog('system', `On-prem Agent launching ephemeral ${engine} container (${image})`);
      } else {
        fallbackReason = 'Docker/Podman unavailable on remote agent — executed in local agent sandbox';
        pushLog('system', `[AGENT FALLBACK] ${fallbackReason}`);
      }
    }

    const childEnv: NodeJS.ProcessEnv =
      executionMode === 'docker-ephemeral'
        ? { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST }
        : {
            PATH:
              process.platform === 'win32'
                ? process.env.PATH || 'C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0'
                : '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
            HOME: runDir,
            TMPDIR: runDir,
            LANG: 'C.UTF-8',
            ...job.env,
            ...(job.traceparent ? { TRACEPARENT: job.traceparent } : {}),
            CRONFORGE_RUN_ID: job.runId,
            CRONFORGE_JOB_ID: job.jobId,
            CRONFORGE_DRY_RUN: job.dryRun ? '1' : '0',
          };

    const child = spawn(bin, args, {
      cwd: runDir,
      env: childEnv,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 1000).unref();
    }, job.timeoutSeconds * 1000);
    timer.unref();

    child.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.length > 0) pushLog('stdout', line);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.length > 0) pushLog('stderr', line);
      }
    });

    const exitCode: number | null = await new Promise((resolve) => {
      child.on('error', (err) => {
        pushLog('stderr', `Agent spawn error: ${err.message}`);
        resolve(-1);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    await flushLogs();
    const durationMs = Math.max(1, Date.now() - startedMs);
    const status = timedOut ? 'TIMEOUT' : exitCode === job.expectedExitCode ? 'SUCCESS' : 'FAILED';

    await fetch(`${serverUrl}/api/v1/agents/runs/${job.runId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${agentToken}`,
      },
      body: JSON.stringify({
        status,
        exitCode,
        durationMs,
        executionMode,
        fallbackReason,
        errorMessage: status === 'SUCCESS' ? null : `Remote agent exited with code ${exitCode}`,
      }),
    });
  } finally {
    await fsp.rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function claimAndExecuteOnce(
  serverUrl: string,
  agentToken: string,
  semaphore?: ConcurrencySemaphore
): Promise<boolean> {
  if (semaphore && !semaphore.tryAcquire()) {
    return false;
  }
  try {
    const claimResp = await fetch(`${serverUrl}/api/v1/agents/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    if (!claimResp.ok) return false;
    const json = (await claimResp.json()) as { data?: { job: RemoteDispatchPayload | null } };
    const job = json.data?.job;
    if (!job) return false;
    await executeRemotePayload(serverUrl, agentToken, job);
    return true;
  } finally {
    semaphore?.release();
  }
}

async function runCli(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const semaphore = new ConcurrencySemaphore(opts.maxConcurrency);
  let agentToken = opts.agentToken;
  let pinnedPublicKeyPem = opts.releasePublicKeyPem ?? null;

  if (!agentToken && opts.enrollToken) {
    const enrollResp = await fetch(`${opts.serverUrl}/api/v1/agents/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enrollmentToken: opts.enrollToken,
        name: opts.name,
        osPlatform: process.platform,
        arch: process.arch,
        runnerVersion: AGENT_RUNNER_VERSION,
        maxConcurrentJobs: opts.maxConcurrency,
        transportMode: opts.natsUrl ? 'nats' : 'https-sse',
      }),
    });
    const body = (await enrollResp.json()) as {
      success: boolean;
      data?: { agentTokenOnce: string; releasePublicKeyPem?: string; agent: { id: string; tags: string[] } };
      error?: { message: string };
    };
    if (!body.success || !body.data) {
      throw new Error(body.error?.message || 'Agent enrollment failed');
    }
    agentToken = body.data.agentTokenOnce;
    if (!pinnedPublicKeyPem && body.data.releasePublicKeyPem) {
      pinnedPublicKeyPem = body.data.releasePublicKeyPem;
    }
    console.log(`[CronForge Agent] Enrolled as ${body.data.agent.id} (tags: ${body.data.agent.tags.join(', ')})`);
  }

  if (!agentToken) {
    throw new Error('Provide either --token cf_agent_... or --enroll-token cf_enroll_...');
  }

  if (opts.once) {
    await claimAndExecuteOnce(opts.serverUrl, agentToken, semaphore);
    return;
  }

  const triggerConcurrentDrain = () => {
    while (semaphore.getActiveCount() < semaphore.getLimit()) {
      if (!semaphore.tryAcquire()) break;
      void (async () => {
        try {
          const claimResp = await fetch(`${opts.serverUrl}/api/v1/agents/claim`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${agentToken}` },
          });
          if (!claimResp.ok) return;
          const json = (await claimResp.json()) as { data?: { job: RemoteDispatchPayload | null } };
          if (json.data?.job) {
            await executeRemotePayload(opts.serverUrl, agentToken!, json.data.job);
          }
        } catch {
          // retry on next trigger
        } finally {
          semaphore.release();
        }
      })();
      break;
    }
  };

  // Symmetric NATS JetStream Durable Pull Consumer with explicit ack/nak
  if (opts.natsUrl) {
    try {
      const nc = await connect({ servers: opts.natsUrl, name: `cronforge-agent-${opts.name}`, timeout: 2500 });
      console.log(`[CronForge Agent] Connected to NATS at ${opts.natsUrl}`);
      const consumerName = `cf_agent_${(opts.name || 'worker').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}`;
      const filterSubject = `${opts.streamName.toLowerCase().replace(/[^a-z0-9_]/g, '_')}.tag.*`;

      try {
        const jsm = await nc.jetstreamManager();
        await jsm.consumers
          .add(opts.streamName, {
            durable_name: consumerName,
            ack_policy: AckPolicy.Explicit,
            deliver_policy: DeliverPolicy.New,
            filter_subject: filterSubject,
            max_ack_pending: opts.maxConcurrency * 2,
          })
          .catch(() => {});

        const js = nc.jetstream();
        const consumer = await js.consumers.get(opts.streamName, consumerName);
        console.log(`[CronForge Agent] Attached Durable JetStream Pull Consumer (${consumerName})`);
        (async () => {
          const messages = await consumer.consume({ max_messages: opts.maxConcurrency });
          for await (const msg of messages) {
            if (!semaphore.tryAcquire()) {
              msg.nak(3000);
              continue;
            }
            void (async () => {
              try {
                const claimResp = await fetch(`${opts.serverUrl}/api/v1/agents/claim`, {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${agentToken}` },
                });
                if (!claimResp.ok) {
                  msg.nak(3000);
                  return;
                }
                const json = (await claimResp.json()) as { data?: { job: RemoteDispatchPayload | null } };
                msg.ack();
                if (json.data?.job) {
                  await executeRemotePayload(opts.serverUrl, agentToken!, json.data.job);
                }
              } catch {
                msg.nak(5000);
              } finally {
                semaphore.release();
              }
            })();
          }
        })().catch(() => {});
      } catch {
        // Fallback to core NATS subject subscription if broker has JetStream disabled
        const sub = nc.subscribe(filterSubject);
        (async () => {
          for await (const _msg of sub) {
            triggerConcurrentDrain();
          }
        })().catch(() => {});
      }
    } catch (err) {
      console.warn(
        `[CronForge Agent] NATS unavailable (${err instanceof Error ? err.message : 'offline'}), using HTTPS/SSE Outbound`
      );
    }
  }

  let updateInProgress = false;
  console.log(
    `[CronForge Agent] Opening HTTPS/SSE outbound stream to ${opts.serverUrl}/api/v1/agents/stream (maxConcurrency=${opts.maxConcurrency})`
  );
  const heartbeat = setInterval(() => {
    void fetch(`${opts.serverUrl}/api/v1/agents/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ transportMode: 'https-sse', runnerVersion: AGENT_RUNNER_VERSION }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          body: {
            data?: {
              maxConcurrentJobs?: number;
              pendingUpdate?: AgentReleaseManifestRecord | null;
              releasePublicKeyPem?: string;
            };
          } | null
        ) => {
          if (body?.data?.maxConcurrentJobs) {
            semaphore.setLimit(body.data.maxConcurrentJobs);
          }
          if (!pinnedPublicKeyPem && body?.data?.releasePublicKeyPem) {
            pinnedPublicKeyPem = body.data.releasePublicKeyPem;
          }
          if (opts.autoUpdate && !updateInProgress && body?.data?.pendingUpdate) {
            updateInProgress = true;
            void verifyAndStageSignedUpdate(
              opts.serverUrl,
              agentToken!,
              body.data.pendingUpdate,
              pinnedPublicKeyPem
            )
              .then((res) => {
                if (res.staged) {
                  console.log(`[CronForge Agent] Verified (Ed25519 + SHA-256) and staged release at ${res.stagedPath}`);
                } else {
                  console.warn(`[CronForge Agent] Update rolled back: ${res.error}`);
                }
              })
              .finally(() => {
                updateInProgress = false;
              });
          }
        }
      )
      .catch(() => {});
  }, 15_000);
  heartbeat.unref();

  while (true) {
    try {
      triggerConcurrentDrain();
      const streamResp = await fetch(`${opts.serverUrl}/api/v1/agents/stream`, {
        headers: { Authorization: `Bearer ${agentToken}` },
      });
      if (streamResp.body) {
        const reader = streamResp.body.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          if (chunk.includes('event: dispatch')) {
            triggerConcurrentDrain();
          }
        }
      }
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('agent', 'worker.ts'));
if (isMain) {
  runCli().catch((err) => {
    console.error(`[CronForge Agent] Fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
