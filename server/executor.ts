import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentTransportManager } from './agentTransport.js';
import { redactSecrets } from './crypto.js';
import type { DagService } from './dag.js';
import type { ControlPlaneDb } from './db.js';
import type { JobRow, JobRunRow } from './db/repositories/jobsRepo.js';
import { eventBus } from './eventBus.js';
import type { KmsService } from './kms.js';
import { logger } from './logger.js';
import type { RunLogBatcher } from './logBatcher.js';
import { executeNativeConnector, isNativeConnectorRuntime } from './nativeConnectors.js';
import type { ResultDeliveryService } from './resultDelivery.js';
import { assertSafeOutboundUrl, validateContainerImageName } from './security.js';
import { formatTraceparent, generateSpanId, generateTraceId, type TelemetryService } from './telemetry.js';
import { DEFAULT_SANDBOX_IMAGES } from './types.js';
import type {
  AllowedMountRecord,
  ContainerNetworkMode,
  ExecutionMode,
  IsolationMode,
  JobRecord,
  JobRunRecord,
  JobRuntime,
  RunStatus,
  RunTrigger,
  SandboxPolicyConfig,
} from './types.js';
import type { WebhookService } from './webhooks.js';
import type { XcomService } from './xcom.js';

const MAX_OUTPUT_BYTES = 1_048_576; // 1 MiB per run
const SAFE_WORK_BASE = os.tmpdir();

export interface ContainerRuntimeStatus {
  available: boolean;
  engine: 'docker' | 'podman' | null;
  version: string | null;
  reason: string | null;
}

type ScriptRuntime = 'bash' | 'python3' | 'node' | 'powershell';

const DEFAULT_CONTAINER_IMAGES: Record<ScriptRuntime, string> = DEFAULT_SANDBOX_IMAGES;

const RUNTIME_MAP: Record<
  ScriptRuntime,
  {
    bin: string;
    containerBin: string;
    ext: string;
    runArgs: (p: string) => string[];
    syntaxCheckArgs: (p: string) => string[];
  }
> = {
  bash: {
    bin: 'bash',
    containerBin: 'sh',
    ext: 'sh',
    runArgs: (p) => [p],
    syntaxCheckArgs: (p) => ['-n', p],
  },
  python3: {
    bin: 'python3',
    containerBin: 'python3',
    ext: 'py',
    runArgs: (p) => [p],
    syntaxCheckArgs: (p) => ['-m', 'py_compile', p],
  },
  node: {
    bin: 'node',
    containerBin: 'node',
    ext: 'mjs',
    runArgs: (p) => [p],
    syntaxCheckArgs: (p) => ['--check', p],
  },
  powershell: {
    bin: process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
    containerBin: 'pwsh',
    ext: 'ps1',
    runArgs: (p) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', p],
    syntaxCheckArgs: (p) => [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${p.replace(/'/g, "''")}',[ref]$t,[ref]$e);if($e -and $e.Count -gt 0){$e|ForEach-Object{[Console]::Error.WriteLine($_.Message)};exit 1}`,
    ],
  },
};

interface ActiveExecution {
  runId: string;
  jobId: string;
  child?: ChildProcess;
  abortController?: AbortController;
  killedByUser: boolean;
  timedOut: boolean;
}

export interface TriggerRunOptions {
  trigger: RunTrigger;
  dryRun?: boolean;
  envOverrides?: Record<string, string>;
  attempt?: number;
  dlqId?: string;
  actorEmail?: string;
  workflowRunId?: string;
  correlationId?: string;
  callbackUrl?: string;
  traceId?: string;
  parentSpanId?: string;
}

export class JobExecutor {
  private activeRuns = new Map<string, ActiveExecution>();
  private retryTimers = new Set<NodeJS.Timeout>();
  private pendingXcomWrites = new Map<string, Promise<unknown>[]>();
  private containerStatusCache: { checkedAt: number; status: ContainerRuntimeStatus } | null = null;
  private agentTransport: AgentTransportManager | null = null;
  private dagService: DagService | null = null;
  private xcom: XcomService | null = null;
  private telemetry: TelemetryService | null = null;
  private logBatcher: RunLogBatcher | null = null;
  private resultDelivery: ResultDeliveryService | null = null;
  private readonly nodeId = `exec-${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService,
    private readonly webhooks: WebhookService
  ) {}

  public attachAgentTransport(transport: AgentTransportManager): void {
    this.agentTransport = transport;
  }

  public attachDagService(dag: DagService): void {
    this.dagService = dag;
  }

  public attachXcomService(xcom: XcomService): void {
    this.xcom = xcom;
  }

  public attachTelemetryService(telemetry: TelemetryService): void {
    this.telemetry = telemetry;
  }

  public attachLogBatcher(batcher: RunLogBatcher): void {
    this.logBatcher = batcher;
  }

  public attachResultDelivery(resultDelivery: ResultDeliveryService): void {
    this.resultDelivery = resultDelivery;
  }

  public detectContainerRuntime(forceRefresh = false): ContainerRuntimeStatus {
    const now = Date.now();
    if (!forceRefresh && this.containerStatusCache && now - this.containerStatusCache.checkedAt < 30_000) {
      return this.containerStatusCache.status;
    }

    for (const candidate of ['docker', 'podman'] as const) {
      try {
        const res = spawnSync(candidate, ['info', '--format', '{{.ServerVersion}}'], {
          shell: false,
          timeout: 1500,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (!res.error && res.status === 0) {
          const version = (res.stdout || '').trim() || 'available';
          const status: ContainerRuntimeStatus = {
            available: true,
            engine: candidate,
            version,
            reason: null,
          };
          this.containerStatusCache = { checkedAt: now, status };
          return status;
        }
      } catch {
        // continue checking next engine
      }
    }

    const unavailable: ContainerRuntimeStatus = {
      available: false,
      engine: null,
      version: null,
      reason: 'Docker/Podman daemon not available on this host',
    };
    this.containerStatusCache = { checkedAt: now, status: unavailable };
    return unavailable;
  }

  public getActiveLocks(): Array<{ runId: string; jobId: string; pid: number | null }> {
    return Array.from(this.activeRuns.values()).map((a) => ({
      runId: a.runId,
      jobId: a.jobId,
      pid: a.child?.pid ?? null,
    }));
  }

  public async isJobRunning(jobId: string): Promise<boolean> {
    for (const active of this.activeRuns.values()) {
      if (active.jobId === jobId) return true;
    }
    const count = await this.store.repos.jobs.countActiveRunsForJob(jobId);
    return count > 0;
  }

  public shutdown(): void {
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    for (const active of this.activeRuns.values()) {
      this.terminateProcessGroup(active);
    }
    this.activeRuns.clear();
  }

  public async recoverOrphanedRuns(): Promise<number> {
    return this.store.repos.jobs.recoverOrphanedRuns(new Date());
  }

  /**
   * Periodic SRE Lease Expiry Watchdog: reaps remote agent runs whose lease or heartbeat expired,
   * unlocking FORBID_OVERLAP and routing them through normal retry / DLQ semantics.
   */
  public async reapExpiredRemoteLeases(nowMs = Date.now()): Promise<number> {
    if (!this.agentTransport) return 0;
    const expired = await this.agentTransport.findExpiredRemoteLeases(nowMs);
    let reaped = 0;

    for (const item of expired) {
      const [run, job] = await Promise.all([this.getRunById(item.runId), this.getJobById(item.jobId)]);
      if (!run || !job || run.status !== 'RUNNING') continue;

      await this.store.repos.operations.updateAgentDispatchStatus(item.runId, 'EXPIRED');

      const { redactList } = await this.resolveJobSecrets(job);
      this.appendLog(item.runId, 'system', `[LEASE WATCHDOG] ${item.reason}`, redactList);
      const durationMs = Math.max(1, nowMs - new Date(run.startedAt).getTime());

      await this.finalizeRun(job, run, job.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE', {
        status: 'TIMEOUT',
        exitCode: 124,
        durationMs,
        errorMessage: item.reason,
        redactList,
        killedByUser: false,
      });
      reaped += 1;
    }

    return reaped;
  }

  public async getJobById(jobId: string): Promise<JobRecord | null> {
    const row = await this.store.repos.jobs.getJobById(jobId);
    if (!row) return null;
    return mapJobRecord(row);
  }

  public async resolveAllowedMounts(mountIds: string[]): Promise<AllowedMountRecord[]> {
    if (!mountIds.length) return [];
    const rows = await this.store.repos.security.listAllowedMounts();
    const byId = new Map<string, AllowedMountRecord>();
    for (const r of rows) {
      if (!r.enabled) continue;
      const m = mapAllowedMountRecord(r);
      byId.set(m.id, m);
    }
    const result: AllowedMountRecord[] = [];
    for (const id of mountIds) {
      const found = byId.get(id);
      if (found) result.push(found);
    }
    return result;
  }

  public async triggerJob(jobId: string, options: TriggerRunOptions): Promise<JobRunRecord> {
    const job = await this.getJobById(jobId);
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }

    const runId = `run_${crypto.randomBytes(8).toString('hex')}`;

    // Distributed concurrency policy enforcement via PostgreSQL job_concurrency_locks
    if (job.concurrencyPolicy === 'FORBID_OVERLAP') {
      const lockTtlMs = Math.max(30_000, (job.timeoutSeconds + 60) * 1000);
      const acquired = await this.store.repos.jobs.acquireJobLock(jobId, runId, this.nodeId, lockTtlMs);
      if (!acquired || (await this.isJobRunning(jobId))) {
        if (acquired) {
          await this.store.repos.jobs.releaseJobLock(jobId, runId);
        }
        const err = new Error(`Concurrency lock active: job "${job.name}" is already running (FORBID_OVERLAP)`);
        (err as Error & { code?: string }).code = 'CONCURRENCY_CONFLICT';
        throw err;
      }
    } else if (job.concurrencyPolicy === 'REPLACE' && (await this.isJobRunning(jobId))) {
      for (const active of this.activeRuns.values()) {
        if (active.jobId === jobId) {
          await this.killRun(active.runId);
        }
      }
    }

    const startedAtDate = new Date();
    const startedAt = startedAtDate.toISOString();
    const attempt = options.attempt ?? 1;
    const maxAttempts = options.dryRun ? 1 : job.maxRetries + 1;
    const envOverrides = sanitizeEnvRecord(options.envOverrides ?? {});
    const isRemoteTarget = Boolean(job.targetAgentTag && job.targetAgentTag.trim() && job.runtime !== 'http');

    const backend = this.resolveExecutionBackend();
    const workerLabel = isRemoteTarget
      ? `agent-tag:${job.targetAgentTag!.trim()}`
      : backend === 'rust'
        ? 'rust-runner'
        : 'local-node-worker';

    const initialStatus: RunStatus = isRemoteTarget ? 'QUEUED' : 'RUNNING';
    const initialExecutionMode: ExecutionMode = isRemoteTarget
      ? 'remote-agent'
      : isNativeConnectorRuntime(job.runtime)
        ? 'native-connector'
        : job.isolationMode === 'docker' && job.runtime !== 'http'
          ? 'docker-ephemeral'
          : 'local-sandbox';

    const workflowRunId = options.workflowRunId?.trim() || `wf_${crypto.randomBytes(6).toString('hex')}`;
    const correlationId = options.correlationId?.trim() || null;
    const callbackUrl = options.callbackUrl?.trim() || null;
    const traceCtx = this.telemetry
      ? this.telemetry.createChildContext(options.traceId, options.parentSpanId)
      : {
          traceId: options.traceId || generateTraceId(),
          spanId: generateSpanId(),
          parentSpanId: options.parentSpanId ?? null,
          sampled: true,
          traceparent: formatTraceparent(options.traceId || generateTraceId(), generateSpanId(), true),
        };

    await this.store.repos.jobs.createRun({
      id: runId,
      jobId: job.id,
      version: job.currentVersion,
      trigger: options.trigger,
      status: initialStatus,
      dryRun: options.dryRun ? 1 : 0,
      exitCode: null,
      durationMs: null,
      worker: workerLabel,
      executionMode: initialExecutionMode,
      fallbackReason: null,
      agentId: null,
      pid: null,
      attempt,
      maxAttempts,
      errorMessage: null,
      envOverridesJson: JSON.stringify(envOverrides),
      workflowRunId,
      correlationId,
      callbackUrl,
      traceId: traceCtx.traceId,
      spanId: traceCtx.spanId,
      startedAt: startedAtDate,
      finishedAt: null,
    });

    if (options.dlqId) {
      await this.store.repos.jobs.markDlqReplayed(options.dlqId, runId);
    }

    const previousStatus = job.status;
    if (previousStatus === 'ACTIVE' || previousStatus === 'FAILING') {
      await this.store.repos.jobs.updateJob(job.id, { status: 'RUNNING' });
    }

    const runRecord: JobRunRecord = {
      id: runId,
      jobId: job.id,
      jobName: job.name,
      jobRuntime: job.runtime,
      version: job.currentVersion,
      trigger: options.trigger,
      status: initialStatus,
      dryRun: Boolean(options.dryRun),
      exitCode: null,
      durationMs: null,
      worker: workerLabel,
      executionMode: initialExecutionMode,
      fallbackReason: null,
      agentId: null,
      pid: null,
      attempt,
      maxAttempts,
      errorMessage: null,
      envOverrides,
      workflowRunId,
      correlationId,
      callbackUrl,
      traceId: traceCtx.traceId,
      spanId: traceCtx.spanId,
      startedAt,
      finishedAt: null,
    };

    eventBus.emitRunStatus({
      runId,
      jobId: job.id,
      status: initialStatus,
      exitCode: null,
      durationMs: null,
      finishedAt: null,
    });

    if (isRemoteTarget) {
      if (!this.agentTransport) {
        await this.finalizeRun(job, runRecord, previousStatus, {
          status: 'FAILED',
          exitCode: 1,
          durationMs: 1,
          errorMessage: 'Remote agent transport is not initialized',
          redactList: [],
          killedByUser: false,
        });
      } else {
        const [{ envMap, redactList }, xcomEnv, resolvedMounts] = await Promise.all([
          this.resolveJobSecrets(job),
          this.xcom ? this.xcom.buildDownstreamEnv(workflowRunId) : Promise.resolve({}),
          this.resolveAllowedMounts(job.allowedMountIds),
        ]);
        const mergedEnv = {
          ...envMap,
          ...xcomEnv,
          ...envOverrides,
          CRONFORGE_WORKFLOW_RUN_ID: workflowRunId,
          CRONFORGE_TRACE_ID: traceCtx.traceId,
          TRACEPARENT: traceCtx.traceparent,
        };
        const mounts = resolvedMounts.map((m) => ({
          hostPath: m.hostPath,
          containerPath: m.containerPath,
          accessMode: m.accessMode,
        }));
        const dispatchRes = await this.agentTransport.enqueueForAgent(job.targetAgentTag!.trim(), {
          runId,
          jobId: job.id,
          jobName: job.name,
          version: job.currentVersion,
          runtime: job.runtime,
          scriptBody: job.scriptBody,
          env: mergedEnv,
          redactValues: redactList,
          timeoutSeconds: job.timeoutSeconds,
          expectedExitCode: job.expectedExitCode,
          dryRun: Boolean(options.dryRun),
          isolationMode: job.isolationMode,
          containerImage: job.containerImage,
          memoryLimitMb: job.memoryLimitMb,
          cpuLimit: job.cpuLimit,
          networkMode: job.networkMode,
          mounts,
          traceparent: traceCtx.traceparent,
        });
        this.appendLog(
          runId,
          'system',
          `Queued for remote on-prem agent [tag=${job.targetAgentTag}, channel=${dispatchRes.channel}, trace=${traceCtx.traceId.slice(0, 12)}] — ${dispatchRes.note}`,
          redactList
        );
      }
      return (await this.getRunById(runId)) ?? runRecord;
    }

    // Execute locally asynchronously while returning the created run immediately
    void this.executeAsync(job, runRecord, previousStatus, backend);

    return runRecord;
  }

  public async appendRemoteLogs(
    runId: string,
    entries: Array<{ stream?: string; line?: string }>
  ): Promise<number> {
    const run = await this.getRunById(runId);
    if (!run) return 0;
    const job = await this.getJobById(run.jobId);
    const { redactList } = job ? await this.resolveJobSecrets(job) : { redactList: [] };

    let count = 0;
    for (const entry of entries) {
      const stream: 'stdout' | 'stderr' | 'system' =
        entry.stream === 'stderr' ? 'stderr' : entry.stream === 'system' ? 'system' : 'stdout';
      const line = String(entry.line ?? '');
      this.appendLog(runId, stream, line, redactList);
      if (stream === 'stdout' && this.xcom && run.workflowRunId) {
        await this.xcom.captureFromLogLine({
          workflowRunId: run.workflowRunId,
          runId,
          jobId: run.jobId,
          line,
          redactValues: redactList,
        });
      }
      count += 1;
    }
    return count;
  }

  public async completeRemoteRun(
    runId: string,
    result: {
      status: RunStatus;
      exitCode: number | null;
      durationMs: number;
      errorMessage?: string | null;
      executionMode?: ExecutionMode;
      fallbackReason?: string | null;
    }
  ): Promise<JobRunRecord | null> {
    const run = await this.getRunById(runId);
    if (!run) return null;
    const job = await this.getJobById(run.jobId);
    if (!job) return null;

    if (result.executionMode || result.fallbackReason !== undefined) {
      await this.store.repos.jobs.updateRun(runId, {
        executionMode: result.executionMode ?? run.executionMode,
        fallbackReason: result.fallbackReason ?? run.fallbackReason,
      });
    }

    await this.agentTransport?.markDispatchCompleted(runId);

    const { redactList } = await this.resolveJobSecrets(job);
    await this.finalizeRun(job, run, job.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE', {
      status: result.status,
      exitCode: result.exitCode,
      durationMs: Math.max(1, Number(result.durationMs || 1)),
      errorMessage: result.errorMessage ?? null,
      redactList,
      killedByUser: result.status === 'KILLED',
    });

    return this.getRunById(runId);
  }

  public async killRun(runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active) {
      const now = new Date();
      const killed = await this.store.repos.jobs.killActiveRunRecord(runId, now);
      if (!killed) return false;
      await this.store.repos.operations.updateAgentDispatchStatus(runId, 'COMPLETED');
      await this.store.repos.jobs.releaseJobLock(killed.jobId, runId);
      eventBus.emitRunStatus({
        runId,
        jobId: killed.jobId,
        status: 'KILLED',
        exitCode: 137,
        durationMs: 0,
        finishedAt: now.toISOString(),
      });
      return true;
    }

    active.killedByUser = true;
    this.appendLog(runId, 'system', 'Operator requested immediate termination (SIGTERM -> SIGKILL)...', []);
    this.terminateProcessGroup(active);
    return true;
  }

  public async waitForRunCompletion(runId: string, timeoutMs = 15_000): Promise<JobRunRecord> {
    const existing = await this.getRunById(runId);
    if (existing && existing.status !== 'RUNNING' && existing.status !== 'QUEUED') {
      return existing;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for run ${runId}`));
      }, timeoutMs);

      const off = eventBus.onRunStatus(runId, (ev) => {
        if (ev.status !== 'RUNNING' && ev.status !== 'QUEUED') {
          clearTimeout(timer);
          off();
          void this.getRunById(runId)
            .then((finalRun) => {
              if (finalRun) resolve(finalRun);
              else reject(new Error(`Run ${runId} disappeared`));
            })
            .catch(reject);
        }
      });
    });
  }

  public async getRunById(runId: string): Promise<JobRunRecord | null> {
    const row = await this.store.repos.jobs.getRunWithJobById(runId);
    if (!row) return null;
    return mapRunRecord(row);
  }

  private resolveExecutionBackend(): 'node' | 'rust' {
    if (process.env.EXECUTION_BACKEND === 'rust') {
      const bin = path.resolve(process.env.RUST_RUNNER_BIN || './rust-runner/target/release/rust-runner');
      if (fs.existsSync(bin)) {
        return 'rust';
      }
    }
    return 'node';
  }

  public async resolveSecretsForKeys(
    secretKeys: string[],
    jobId?: string | null
  ): Promise<{ envMap: Record<string, string>; redactList: string[] }> {
    const envMap: Record<string, string> = {};
    const redactList: string[] = [];

    if (secretKeys.length === 0) return { envMap, redactList };

    const rows = await this.store.repos.security.listSecretsForJob(jobId);

    const byName = new Map<string, { ciphertext: string; scope: string }>();
    for (const r of rows) {
      if (!secretKeys.includes(r.keyName)) continue;
      const existing = byName.get(r.keyName);
      if (!existing || r.scope === 'job') {
        byName.set(r.keyName, { ciphertext: r.ciphertext, scope: r.scope });
      }
    }

    for (const [keyName, entry] of byName.entries()) {
      try {
        const plain = await this.kms.decrypt(entry.ciphertext);
        envMap[keyName] = plain;
        if (plain.length >= 4 && keyName !== 'APP_ENV') {
          redactList.push(plain);
        }
      } catch (err) {
        logger.debug({ err, keyName }, 'Skipped unreadable secret key during job execution');
      }
    }

    return { envMap, redactList };
  }

  private async resolveJobSecrets(job: JobRecord): Promise<{ envMap: Record<string, string>; redactList: string[] }> {
    return this.resolveSecretsForKeys(job.secretKeys, job.id);
  }

  private trackXcomWrite(runId: string, promise: Promise<unknown>): void {
    const list = this.pendingXcomWrites.get(runId) ?? [];
    list.push(
      promise.catch((err) => {
        logger.debug({ err, runId }, 'XCom capture write failed');
      })
    );
    this.pendingXcomWrites.set(runId, list);
  }

  private async flushPendingXcomWrites(runId: string): Promise<void> {
    const list = this.pendingXcomWrites.get(runId);
    if (!list || list.length === 0) return;
    this.pendingXcomWrites.delete(runId);
    await Promise.allSettled(list);
  }

  private appendLog(
    runId: string,
    stream: 'stdout' | 'stderr' | 'system',
    rawLine: string,
    redactValues: string[]
  ): void {
    const ts = new Date().toISOString();
    const safeLine = redactSecrets(rawLine, redactValues);
    if (this.logBatcher) {
      this.logBatcher.enqueue(runId, stream, safeLine, ts);
      return;
    }

    void this.store.repos.jobs
      .insertSingleLogLine({ runId, ts, stream, line: safeLine })
      .then((id) => {
        eventBus.emitRunLog({
          id,
          runId,
          ts,
          stream,
          line: safeLine,
        });
      })
      .catch((err) => {
        logger.error({ err, runId }, 'Failed to insert single run log line');
      });
  }

  private terminateProcessGroup(active: ActiveExecution): void {
    if (active.abortController) {
      active.abortController.abort();
    }
    const pid = active.child?.pid;
    if (!pid) return;
    try {
      if (process.platform !== 'win32') {
        process.kill(-pid, 'SIGTERM');
      } else {
        active.child?.kill('SIGTERM');
      }
    } catch {
      try {
        active.child?.kill('SIGTERM');
      } catch {
        // Process already exited
      }
    }
    setTimeout(() => {
      try {
        if (process.platform !== 'win32') {
          process.kill(-pid, 'SIGKILL');
        } else {
          active.child?.kill('SIGKILL');
        }
      } catch {
        try {
          active.child?.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }
    }, 1200).unref();
  }

  private async executeAsync(
    job: JobRecord,
    run: JobRunRecord,
    previousJobStatus: string,
    backend: 'node' | 'rust'
  ): Promise<void> {
    const startedMs = Date.now();
    const [{ envMap, redactList }, xcomEnv] = await Promise.all([
      this.resolveJobSecrets(job),
      this.xcom && run.workflowRunId ? this.xcom.buildDownstreamEnv(run.workflowRunId) : Promise.resolve({}),
    ]);
    const traceparent = run.traceId && run.spanId ? formatTraceparent(run.traceId, run.spanId, true) : undefined;
    const mergedEnv: Record<string, string> = {
      ...envMap,
      ...xcomEnv,
      ...run.envOverrides,
      ...(run.workflowRunId ? { CRONFORGE_WORKFLOW_RUN_ID: run.workflowRunId } : {}),
      ...(run.traceId ? { CRONFORGE_TRACE_ID: run.traceId } : {}),
      ...(traceparent ? { TRACEPARENT: traceparent } : {}),
    };

    const active: ActiveExecution = {
      runId: run.id,
      jobId: job.id,
      killedByUser: false,
      timedOut: false,
    };
    this.activeRuns.set(run.id, active);

    void this.webhooks.dispatchEvent('job.started', {
      runId: run.id,
      jobId: job.id,
      jobName: job.name,
      trigger: run.trigger,
      version: run.version,
      traceId: run.traceId ?? null,
    });

    this.appendLog(
      run.id,
      'system',
      `Execution started [worker=${run.worker}, runtime=${job.runtime}, isolation=${job.isolationMode}, version=v${run.version}, attempt=${run.attempt}/${run.maxAttempts}${run.traceId ? `, trace=${run.traceId.slice(0, 12)}` : ''}${run.dryRun ? ', DRY-RUN' : ''}]`,
      redactList
    );

    let status: RunStatus = 'FAILED';
    let exitCode: number | null = null;
    let errorMessage: string | null = null;

    const runDir = path.join(SAFE_WORK_BASE, `cronforge-run-${run.id}`);
    try {
      fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(runDir, 0o700);
      } catch {
        // Ignore chmod on Windows
      }

      if (job.runtime === 'http') {
        const httpRes = await this.executeHttpJob(job, run, active, mergedEnv, redactList);
        status = httpRes.status;
        exitCode = httpRes.exitCode;
        errorMessage = httpRes.errorMessage;
      } else if (isNativeConnectorRuntime(job.runtime)) {
        await this.store.repos.jobs.updateRun(run.id, {
          executionMode: 'native-connector',
          worker: 'native-connector-engine',
        });
        const resolvedMounts = await this.resolveAllowedMounts(job.allowedMountIds);
        const mounts = resolvedMounts.map((m) => ({
          hostPath: m.hostPath,
          containerPath: m.containerPath,
          accessMode: m.accessMode,
        }));
        const nativeAbort = new AbortController();
        active.abortController = nativeAbort;
        const nativeRes = await executeNativeConnector({
          runtime: job.runtime,
          scriptBody: job.scriptBody,
          env: mergedEnv,
          mounts,
          runDir,
          dryRun: run.dryRun,
          timeoutSeconds: job.timeoutSeconds,
          signal: nativeAbort.signal,
          log: (stream, line) => this.appendLog(run.id, stream, line, redactList),
          emitXcom: (key, value) => {
            if (this.xcom && run.workflowRunId && !run.dryRun) {
              this.trackXcomWrite(
                run.id,
                this.xcom.recordOutput({
                  workflowRunId: run.workflowRunId,
                  runId: run.id,
                  jobId: job.id,
                  key,
                  value,
                  redactValues: redactList,
                })
              );
            }
          },
        });
        status = active.killedByUser ? 'KILLED' : nativeRes.status;
        exitCode = active.killedByUser ? 137 : nativeRes.exitCode;
        errorMessage = active.killedByUser ? 'Connector execution cancelled by operator' : nativeRes.errorMessage;
      } else if (job.isolationMode === 'docker') {
        const containerRuntime = this.detectContainerRuntime();
        const sandboxPolicy = await this.store.getSetting<SandboxPolicyConfig>('sandbox_policy', {
          defaultIsolation: 'local',
          defaultImages: DEFAULT_CONTAINER_IMAGES,
          defaultMemoryMb: 256,
          defaultCpuLimit: 0.5,
          defaultNetworkMode: 'none',
          allowFallbackToLocal: true,
        });

        if (containerRuntime.available && containerRuntime.engine) {
          await this.store.repos.jobs.updateRun(run.id, {
            executionMode: 'docker-ephemeral',
            fallbackReason: null,
            worker: `${containerRuntime.engine}-ephemeral`,
          });
          const dockerRes = await this.executeWithContainerSandbox(
            containerRuntime.engine,
            job,
            run,
            active,
            runDir,
            mergedEnv,
            redactList,
            sandboxPolicy
          );
          status = dockerRes.status;
          exitCode = dockerRes.exitCode;
          errorMessage = dockerRes.errorMessage;
        } else if (sandboxPolicy.allowFallbackToLocal) {
          const scriptRt = job.runtime as ScriptRuntime;
          const fallbackMsg = `Docker/Podman daemon unavailable on host — executed in isolated local sandbox (requested image=${job.containerImage || sandboxPolicy.defaultImages[scriptRt] || DEFAULT_CONTAINER_IMAGES[scriptRt]}, limits=${job.memoryLimitMb}MB/${job.cpuLimit}vCPU)`;
          await this.store.repos.jobs.updateRun(run.id, {
            executionMode: 'local-sandbox',
            fallbackReason: fallbackMsg,
          });
          this.appendLog(run.id, 'system', `[SANDBOX FALLBACK] ${fallbackMsg}`, redactList);

          const fallbackRes =
            backend === 'rust'
              ? await this.executeWithRustRunner(job, run, active, runDir, mergedEnv, redactList)
              : await this.executeWithNodeSandbox(job, run, active, runDir, mergedEnv, redactList);
          status = fallbackRes.status;
          exitCode = fallbackRes.exitCode;
          errorMessage = fallbackRes.errorMessage;
        } else {
          status = 'FAILED';
          exitCode = 125;
          errorMessage =
            'Docker/Podman daemon is unavailable and local sandbox fallback is disabled by security policy.';
          this.appendLog(run.id, 'stderr', errorMessage, redactList);
        }
      } else if (backend === 'rust') {
        const rustRes = await this.executeWithRustRunner(job, run, active, runDir, mergedEnv, redactList);
        status = rustRes.status;
        exitCode = rustRes.exitCode;
        errorMessage = rustRes.errorMessage;
      } else {
        const nodeRes = await this.executeWithNodeSandbox(job, run, active, runDir, mergedEnv, redactList);
        status = nodeRes.status;
        exitCode = nodeRes.exitCode;
        errorMessage = nodeRes.errorMessage;
      }
    } catch (err) {
      status = active.killedByUser ? 'KILLED' : active.timedOut ? 'TIMEOUT' : 'FAILED';
      errorMessage = err instanceof Error ? err.message : 'Unexpected execution error';
      this.appendLog(run.id, 'stderr', `Execution error: ${errorMessage}`, redactList);
    } finally {
      this.activeRuns.delete(run.id);
      try {
        fs.rmSync(runDir, { recursive: true, force: true });
      } catch (err) {
        logger.debug({ err, runDir }, 'Best-effort runDir cleanup failed');
      }
    }

    const durationMs = Math.max(1, Date.now() - startedMs);
    await this.finalizeRun(job, run, previousJobStatus, {
      status,
      exitCode,
      durationMs,
      errorMessage,
      redactList,
      killedByUser: active.killedByUser,
    });
  }

  private async finalizeRun(
    job: JobRecord,
    run: JobRunRecord,
    previousJobStatus: string,
    outcome: {
      status: RunStatus;
      exitCode: number | null;
      durationMs: number;
      errorMessage: string | null;
      redactList: string[];
      killedByUser: boolean;
    }
  ): Promise<void> {
    const finishedAtDate = new Date();
    const finishedAt = finishedAtDate.toISOString();
    const { status, exitCode, durationMs, errorMessage, redactList, killedByUser } = outcome;

    // Ensure all XCom writes captured during stdout streaming are committed before result finalization
    await this.flushPendingXcomWrites(run.id);

    this.appendLog(
      run.id,
      'system',
      `Execution finished [status=${status}, exit_code=${exitCode ?? 'null'}, duration=${durationMs}ms]`,
      redactList
    );

    // Flush batched logs and finalize versioned cronforge.result.v1 + Transactional Outbox
    // BEFORE marking job_runs terminal so polling clients immediately see READY on GET /result
    if (this.logBatcher) {
      await this.logBatcher.flush().catch((err) => {
        logger.warn({ err, runId: run.id }, 'LogBatcher flush failed during finalizeRun');
      });
    }

    let finalizedResult: {
      envelope: { integrity: { sha256: string }; output: unknown };
      includeOutputInCallback: boolean;
    } | null = null;
    if (this.resultDelivery && !run.dryRun) {
      try {
        finalizedResult = await this.resultDelivery.finalizeRunResult({
          run: { ...run, status, exitCode, durationMs, errorMessage, finishedAt },
          job,
          status,
          exitCode,
          durationMs,
          errorMessage,
          finishedAt,
          redactList,
        });
      } catch (err) {
        logger.error({ err, runId: run.id, jobId: job.id }, 'ResultDelivery finalizeRunResult failed');
      }
    }

    await this.store.repos.jobs.updateRun(run.id, {
      status,
      exitCode,
      durationMs,
      errorMessage,
      finishedAt: finishedAtDate,
    });

    // Release distributed concurrency lock once run transitions to terminal state
    await this.store.repos.jobs.releaseJobLock(job.id, run.id).catch((err) => {
      logger.warn({ err, jobId: job.id, runId: run.id }, 'Failed releasing distributed job concurrency lock');
    });

    const avgMs = await this.store.repos.jobs.getAverageDurationMs(job.id);

    const nextJobStatus = previousJobStatus === 'PAUSED' ? 'PAUSED' : status === 'SUCCESS' ? 'ACTIVE' : 'FAILING';

    await this.store.repos.jobs.updateJob(job.id, {
      status: nextJobStatus,
      lastRunAt: finishedAtDate,
      lastRunStatus: status,
      avgDurationMs: avgMs,
      updatedAt: finishedAtDate,
    });

    eventBus.emitRunStatus({
      runId: run.id,
      jobId: job.id,
      status,
      exitCode,
      durationMs,
      finishedAt,
    });

    if (status === 'SUCCESS') {
      if (job.lastRunStatus && job.lastRunStatus !== 'SUCCESS') {
        void this.webhooks.dispatchEvent('job.recovered', {
          runId: run.id,
          jobId: job.id,
          jobName: job.name,
          durationMs,
        });
      }
      void this.webhooks.dispatchEvent('job.succeeded', {
        runId: run.id,
        jobId: job.id,
        jobName: job.name,
        exitCode,
        durationMs,
      });
    } else {
      const eventType = status === 'TIMEOUT' ? 'job.timeout' : 'job.failed';
      void this.webhooks.dispatchEvent(eventType, {
        runId: run.id,
        jobId: job.id,
        jobName: job.name,
        status,
        exitCode,
        errorMessage,
        durationMs,
      });

      let willRetry = false;
      if (!run.dryRun && !killedByUser && run.attempt < run.maxAttempts) {
        willRetry = true;
        const delayMs = job.retryBackoffSec * Math.pow(2, run.attempt - 1) * 1000;
        this.appendLog(
          run.id,
          'system',
          `Scheduling automatic retry attempt ${run.attempt + 1}/${run.maxAttempts} in ${Math.round(delayMs / 1000)}s...`,
          redactList
        );
        const timer = setTimeout(() => {
          this.retryTimers.delete(timer);
          void this.triggerJob(job.id, {
            trigger: 'RETRY',
            attempt: run.attempt + 1,
            envOverrides: run.envOverrides,
            workflowRunId: run.workflowRunId ?? undefined,
            correlationId: run.correlationId ?? undefined,
            callbackUrl: run.callbackUrl ?? undefined,
          }).catch((err) => {
            logger.warn({ err, jobId: job.id, runId: run.id }, 'Automatic retry trigger failed');
          });
        }, delayMs);
        timer.unref();
        this.retryTimers.add(timer);
      } else if (!run.dryRun) {
        const dlqId = `dlq_${crypto.randomBytes(8).toString('hex')}`;
        const errorCode =
          status === 'TIMEOUT' ? 'TIMEOUT' : status === 'KILLED' ? 'KILLED' : `EXIT_${exitCode ?? 'ERR'}`;
        await this.store.repos.jobs.insertDlq({
          id: dlqId,
          runId: run.id,
          jobId: job.id,
          exitCode,
          errorCode,
          errorSummary: errorMessage ?? `Job terminated with status ${status}`,
          envOverridesJson: JSON.stringify(run.envOverrides),
          replayed: 0,
          createdAt: finishedAtDate,
        });
      }

      if (willRetry) {
        return;
      }
    }

    // Record OpenTelemetry execution span
    if (this.telemetry && run.traceId && run.spanId) {
      this.telemetry.recordSpan({
        traceId: run.traceId,
        spanId: run.spanId,
        parentSpanId: null,
        name: `job.execute ${job.slug}`,
        kind: 'INTERNAL',
        status: status === 'SUCCESS' ? 'OK' : 'ERROR',
        startedAt: run.startedAt,
        durationMs,
        attributes: {
          'cronforge.run_id': run.id,
          'cronforge.job_id': job.id,
          'cronforge.job_runtime': job.runtime,
          'cronforge.execution_mode': run.executionMode,
          'cronforge.trigger': run.trigger,
          'cronforge.status': status,
          'cronforge.exit_code': exitCode ?? -1,
          'cronforge.workflow_run_id': run.workflowRunId ?? '',
        },
      });
    }

    // Async API callback notification (if caller supplied a validated callbackUrl on dispatch)
    if (run.callbackUrl && !run.dryRun) {
      void this.webhooks.deliverRunCallback(run.callbackUrl, {
        schemaVersion: 'cronforge.result.v1',
        runId: run.id,
        jobId: job.id,
        jobName: job.name,
        workflowRunId: run.workflowRunId ?? null,
        correlationId: run.correlationId ?? null,
        traceId: run.traceId ?? null,
        status,
        exitCode,
        durationMs,
        errorMessage,
        finishedAt,
        resultUrl: `/api/v1/runs/${run.id}/result`,
        ackUrl: `/api/v1/runs/${run.id}/result/ack`,
        outputSha256: finalizedResult?.envelope.integrity.sha256 ?? null,
        ...(finalizedResult?.includeOutputInCallback ? { output: finalizedResult.envelope.output } : {}),
      });
    }

    // Trigger downstream DAG children (parallel fan-out & ALL_PARENTS/ANY_PARENT join)
    if (this.dagService && !run.dryRun && run.workflowRunId) {
      const readyChildren = await this.dagService.resolveReadyChildren(job.id, status, run.workflowRunId);
      for (const child of readyChildren) {
        this.appendLog(
          run.id,
          'system',
          `[DAG] Triggering downstream job ${child.childJobId} (workflow=${run.workflowRunId})`,
          redactList
        );
        void this.triggerJob(child.childJobId, {
          trigger: 'DAG',
          workflowRunId: run.workflowRunId,
          correlationId: run.correlationId ?? undefined,
          traceId: run.traceId ?? undefined,
          parentSpanId: run.spanId ?? undefined,
        }).catch((err) => {
          this.appendLog(
            run.id,
            'stderr',
            `[DAG] Failed to launch downstream job ${child.childJobId}: ${err instanceof Error ? err.message : String(err)}`,
            redactList
          );
        });
      }
    }

    // Offload large completed run logs to Garage S3 object storage when configured
    if (this.logBatcher) {
      void this.logBatcher.offloadRunIfNeeded(run.id).catch((err) => {
        logger.debug({ err, runId: run.id }, 'Garage S3 log offload skipped or failed');
      });
    }
  }

  private resolveSafeWorkingDir(requested: string | null, fallbackDir: string): string {
    if (!requested || !requested.trim()) return fallbackDir;
    const resolved = path.resolve(requested.trim());
    const allowedRoots = [path.resolve(SAFE_WORK_BASE), path.resolve('/tmp')];
    const isAllowed = allowedRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
    if (!isAllowed || !fs.existsSync(resolved)) {
      return fallbackDir;
    }
    try {
      const realTarget = fs.realpathSync(resolved);
      const realRoots = allowedRoots.filter((root) => fs.existsSync(root)).map((root) => fs.realpathSync(root));
      const realAllowed = realRoots.some((root) => realTarget === root || realTarget.startsWith(root + path.sep));
      if (!realAllowed) {
        return fallbackDir;
      }
      return realTarget;
    } catch {
      return fallbackDir;
    }
  }

  private async executeWithContainerSandbox(
    engine: 'docker' | 'podman',
    job: JobRecord,
    run: JobRunRecord,
    active: ActiveExecution,
    runDir: string,
    mergedEnv: Record<string, string>,
    redactList: string[],
    policy: SandboxPolicyConfig
  ): Promise<{ status: RunStatus; exitCode: number | null; errorMessage: string | null }> {
    const scriptRt = job.runtime as ScriptRuntime;
    const rt = RUNTIME_MAP[scriptRt];
    if (!rt) {
      throw new Error(`Unsupported container runtime: ${job.runtime}`);
    }

    const scriptFileName = `script.${rt.ext}`;
    const scriptPath = path.join(runDir, scriptFileName);
    fs.writeFileSync(scriptPath, job.scriptBody, { encoding: 'utf8', mode: 0o555 });
    try {
      fs.chmodSync(scriptPath, 0o555);
    } catch {
      // ignore on win32
    }

    const image = validateContainerImageName(
      job.containerImage?.trim() || policy.defaultImages[scriptRt] || DEFAULT_CONTAINER_IMAGES[scriptRt]
    );
    const mounts = await this.resolveAllowedMounts(job.allowedMountIds);
    const containerScriptPath = `/workspace/${scriptFileName}`;

    const dockerArgs: string[] = [
      'run',
      '--rm',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      '--pids-limit=128',
      '--memory',
      `${job.memoryLimitMb}m`,
      '--cpus',
      String(job.cpuLimit),
      '--network',
      job.networkMode,
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=64m',
      '-w',
      '/workspace',
      '-v',
      `${scriptPath}:${containerScriptPath}:ro`,
    ];

    for (const m of mounts) {
      dockerArgs.push('-v', `${m.hostPath}:${m.containerPath}:${m.accessMode}`);
    }

    const containerEnv: Record<string, string> = {
      CRONFORGE_RUN_ID: run.id,
      CRONFORGE_JOB_ID: job.id,
      CRONFORGE_DRY_RUN: run.dryRun ? '1' : '0',
      ...mergedEnv,
    };
    for (const [k, v] of Object.entries(containerEnv)) {
      dockerArgs.push('-e', `${k}=${v}`);
    }

    const innerArgs = run.dryRun ? rt.syntaxCheckArgs(containerScriptPath) : rt.runArgs(containerScriptPath);
    dockerArgs.push(image, rt.containerBin, ...innerArgs);

    this.appendLog(
      run.id,
      'system',
      `Launching ephemeral ${engine} container [image=${image}, mem=${job.memoryLimitMb}MB, cpu=${job.cpuLimit}, net=${job.networkMode}, mounts=${mounts.length}]`,
      redactList
    );

    return this.spawnAndStream(engine, dockerArgs, {
      cwd: runDir,
      env: process.env,
      job,
      run,
      active,
      redactList,
    });
  }

  private async executeWithNodeSandbox(
    job: JobRecord,
    run: JobRunRecord,
    active: ActiveExecution,
    runDir: string,
    mergedEnv: Record<string, string>,
    redactList: string[]
  ): Promise<{ status: RunStatus; exitCode: number | null; errorMessage: string | null }> {
    const rt = RUNTIME_MAP[job.runtime as ScriptRuntime];
    if (!rt) {
      throw new Error(`Unsupported runtime: ${job.runtime}`);
    }

    const scriptPath = path.join(runDir, `script.${rt.ext}`);
    fs.writeFileSync(scriptPath, job.scriptBody, { encoding: 'utf8', mode: 0o700 });
    try {
      fs.chmodSync(scriptPath, 0o700);
    } catch {
      // ignore on win32
    }

    const cwd = this.resolveSafeWorkingDir(job.workingDir, runDir);
    const args = run.dryRun ? rt.syntaxCheckArgs(scriptPath) : rt.runArgs(scriptPath);

    if (run.dryRun) {
      this.appendLog(
        run.id,
        'system',
        `Dry-run mode: running static syntax verification (${rt.bin}) without executing side effects.`,
        redactList
      );
    }

    const cleanEnv: NodeJS.ProcessEnv = {
      PATH:
        process.platform === 'win32'
          ? process.env.PATH || 'C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0'
          : '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: runDir,
      TMPDIR: runDir,
      LANG: 'C.UTF-8',
      CRONFORGE_RUN_ID: run.id,
      CRONFORGE_JOB_ID: job.id,
      CRONFORGE_DRY_RUN: run.dryRun ? '1' : '0',
      ...mergedEnv,
    };

    return this.spawnAndStream(rt.bin, args, {
      cwd,
      env: cleanEnv,
      job,
      run,
      active,
      redactList,
    });
  }

  private spawnAndStream(
    binary: string,
    args: string[],
    opts: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      job: JobRecord;
      run: JobRunRecord;
      active: ActiveExecution;
      redactList: string[];
    }
  ): Promise<{ status: RunStatus; exitCode: number | null; errorMessage: string | null }> {
    const { cwd, env, job, run, active, redactList } = opts;

    return new Promise((resolve) => {
      const child = spawn(binary, args, {
        cwd,
        env,
        detached: process.platform !== 'win32',
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      active.child = child;
      if (child.pid) {
        void this.store.repos.jobs.updateRun(run.id, { pid: child.pid }).catch((err) => {
          logger.debug({ err, runId: run.id }, 'Failed recording child PID on job_run');
        });
      }

      let totalBytes = 0;
      let truncated = false;
      let stdoutBuf = '';
      let stderrBuf = '';

      const flushChunk = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
        if (truncated) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_OUTPUT_BYTES) {
          truncated = true;
          this.appendLog(
            run.id,
            'system',
            `Output limit (${MAX_OUTPUT_BYTES} bytes) reached; further output truncated.`,
            redactList
          );
          return;
        }
        const text = chunk.toString('utf8');
        if (stream === 'stdout') {
          stdoutBuf += text;
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() ?? '';
          for (const line of lines) {
            this.appendLog(run.id, 'stdout', line, redactList);
            if (!run.dryRun && this.xcom && run.workflowRunId) {
              this.trackXcomWrite(
                run.id,
                this.xcom.captureFromLogLine({
                  workflowRunId: run.workflowRunId,
                  runId: run.id,
                  jobId: job.id,
                  line,
                  redactValues: redactList,
                })
              );
            }
          }
        } else {
          stderrBuf += text;
          const lines = stderrBuf.split(/\r?\n/);
          stderrBuf = lines.pop() ?? '';
          for (const line of lines) {
            this.appendLog(run.id, 'stderr', line, redactList);
          }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => flushChunk('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer) => flushChunk('stderr', chunk));

      const timeoutTimer = setTimeout(() => {
        active.timedOut = true;
        this.appendLog(
          run.id,
          'system',
          `Execution exceeded timeout (${job.timeoutSeconds}s). Sending SIGTERM -> SIGKILL to process group...`,
          redactList
        );
        this.terminateProcessGroup(active);
      }, job.timeoutSeconds * 1000);
      timeoutTimer.unref();

      child.on('error', (err) => {
        clearTimeout(timeoutTimer);
        resolve({
          status: 'FAILED',
          exitCode: -1,
          errorMessage: `Failed to spawn ${binary}: ${err.message}`,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timeoutTimer);
        if (stdoutBuf.length > 0) {
          this.appendLog(run.id, 'stdout', stdoutBuf, redactList);
          if (!run.dryRun && this.xcom && run.workflowRunId) {
            this.trackXcomWrite(
              run.id,
              this.xcom.captureFromLogLine({
                workflowRunId: run.workflowRunId,
                runId: run.id,
                jobId: job.id,
                line: stdoutBuf,
                redactValues: redactList,
              })
            );
          }
        }
        if (stderrBuf.length > 0) this.appendLog(run.id, 'stderr', stderrBuf, redactList);

        if (active.killedByUser) {
          resolve({
            status: 'KILLED',
            exitCode: code ?? 137,
            errorMessage: 'Process terminated by operator',
          });
          return;
        }
        if (active.timedOut) {
          resolve({
            status: 'TIMEOUT',
            exitCode: code ?? 124,
            errorMessage: `Execution timed out after ${job.timeoutSeconds}s`,
          });
          return;
        }
        const expected = run.dryRun ? 0 : job.expectedExitCode;
        if (code === expected) {
          if (run.dryRun) {
            this.appendLog(run.id, 'system', 'Dry-run syntax check passed cleanly.', redactList);
          }
          resolve({ status: 'SUCCESS', exitCode: code, errorMessage: null });
        } else {
          resolve({
            status: 'FAILED',
            exitCode: code ?? 1,
            errorMessage: `Process exited with code ${code ?? 'null'} (expected ${expected})`,
          });
        }
      });
    });
  }

  private async executeWithRustRunner(
    job: JobRecord,
    run: JobRunRecord,
    active: ActiveExecution,
    runDir: string,
    mergedEnv: Record<string, string>,
    redactList: string[]
  ): Promise<{ status: RunStatus; exitCode: number | null; errorMessage: string | null }> {
    const binPath = path.resolve(process.env.RUST_RUNNER_BIN || './rust-runner/target/release/rust-runner');
    const contractPayload = JSON.stringify({
      contract_version: '1.0',
      run_id: run.id,
      job_id: job.id,
      runtime: job.runtime,
      script_body: job.scriptBody,
      args: [],
      env: mergedEnv,
      redact_values: redactList,
      working_dir: runDir,
      timeout_ms: job.timeoutSeconds * 1000,
      max_output_bytes: MAX_OUTPUT_BYTES,
      dry_run: run.dryRun,
    });

    return new Promise((resolve) => {
      const child = spawn(binPath, [], {
        detached: process.platform !== 'win32',
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      active.child = child;

      let stdoutAcc = '';
      let stderrBuf = '';

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutAcc += chunk.toString('utf8');
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as { stream?: 'stdout' | 'stderr' | 'system'; line?: string };
            this.appendLog(run.id, parsed.stream ?? 'stdout', parsed.line ?? line, redactList);
          } catch {
            this.appendLog(run.id, 'stderr', line, redactList);
          }
        }
      });

      child.stdin?.write(contractPayload);
      child.stdin?.end();

      child.on('error', (err) => {
        resolve({ status: 'FAILED', exitCode: -1, errorMessage: `rust-runner spawn failed: ${err.message}` });
      });

      child.on('close', (code) => {
        if (active.killedByUser) {
          resolve({ status: 'KILLED', exitCode: code ?? 137, errorMessage: 'Process terminated by operator' });
          return;
        }
        try {
          const report = JSON.parse(stdoutAcc.trim()) as {
            status: RunStatus;
            exit_code: number | null;
            timed_out: boolean;
            error: string | null;
          };
          resolve({
            status: report.timed_out ? 'TIMEOUT' : report.status,
            exitCode: report.exit_code,
            errorMessage: report.error,
          });
        } catch {
          resolve({
            status: code === 0 ? 'SUCCESS' : 'FAILED',
            exitCode: code,
            errorMessage: code === 0 ? null : 'rust-runner returned invalid contract JSON',
          });
        }
      });
    });
  }

  private async executeHttpJob(
    job: JobRecord,
    run: JobRunRecord,
    active: ActiveExecution,
    mergedEnv: Record<string, string>,
    redactList: string[]
  ): Promise<{ status: RunStatus; exitCode: number | null; errorMessage: string | null }> {
    const targetUrl = job.httpUrl || job.scriptBody.trim();
    const method = (job.httpMethod || 'GET').toUpperCase();
    const safeUrl = await assertSafeOutboundUrl(targetUrl);

    if (run.dryRun) {
      this.appendLog(
        run.id,
        'system',
        `Dry-run HTTP verification: ${method} ${safeUrl.toString()} passed SSRF guard.`,
        redactList
      );
      return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
    }

    const controller = new AbortController();
    active.abortController = controller;
    const timer = setTimeout(() => {
      active.timedOut = true;
      controller.abort();
    }, job.timeoutSeconds * 1000);

    try {
      const headers: Record<string, string> = {
        'User-Agent': 'CronForge-HTTP-Runner/1.0',
        ...(job.httpHeaders ?? {}),
      };
      for (const [k, v] of Object.entries(headers)) {
        headers[k] = v.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key: string) => mergedEnv[key] ?? '');
      }

      const sensitiveHeaderNames = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key']);
      let activeHeaders: Record<string, string> = { ...headers };
      this.appendLog(run.id, 'system', `Dispatching HTTP ${method} ${safeUrl.toString()}`, redactList);
      let currentUrl = safeUrl;
      let resp!: globalThis.Response;
      for (let hop = 0; hop <= 3; hop += 1) {
        resp = await fetch(currentUrl.toString(), {
          method,
          headers: activeHeaders,
          redirect: 'manual',
          signal: controller.signal,
        });
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get('location');
          if (!loc) break;
          if (hop === 3) {
            throw new Error('Too many HTTP redirects (max 3)');
          }
          const nextAbsolute = new URL(loc, currentUrl).toString();
          const nextUrl = await assertSafeOutboundUrl(nextAbsolute);
          if (nextUrl.origin !== currentUrl.origin) {
            const stripped: Record<string, string> = {};
            for (const [k, v] of Object.entries(activeHeaders)) {
              if (!sensitiveHeaderNames.has(k.toLowerCase())) {
                stripped[k] = v;
              }
            }
            activeHeaders = stripped;
          }
          currentUrl = nextUrl;
          this.appendLog(
            run.id,
            'system',
            `Following validated redirect (${resp.status}) -> ${currentUrl.toString()}`,
            redactList
          );
          continue;
        }
        break;
      }
      const text = (await resp.text()).slice(0, 4096);
      this.appendLog(run.id, 'stdout', `HTTP ${resp.status} ${resp.statusText}`, redactList);
      if (text) this.appendLog(run.id, 'stdout', text, redactList);

      if (resp.ok) {
        return { status: 'SUCCESS', exitCode: 0, errorMessage: null };
      }
      return {
        status: 'FAILED',
        exitCode: resp.status,
        errorMessage: `HTTP endpoint returned status ${resp.status}`,
      };
    } catch (err) {
      if (active.killedByUser) {
        return { status: 'KILLED', exitCode: 137, errorMessage: 'HTTP request aborted by operator' };
      }
      if (active.timedOut) {
        return {
          status: 'TIMEOUT',
          exitCode: 124,
          errorMessage: `HTTP request timed out after ${job.timeoutSeconds}s`,
        };
      }
      return { status: 'FAILED', exitCode: 1, errorMessage: err instanceof Error ? err.message : 'HTTP error' };
    } finally {
      clearTimeout(timer);
    }
  }
}

function sanitizeEnvRecord(input: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

export function mapAllowedMountRecord(row: {
  id: string;
  name: string;
  hostPath: string;
  containerPath: string;
  accessMode: string;
  description: string;
  enabled: number;
  createdBy: string;
  createdAt: string;
}): AllowedMountRecord {
  return {
    id: row.id,
    name: row.name,
    hostPath: row.hostPath,
    containerPath: row.containerPath,
    accessMode: row.accessMode === 'rw' ? 'rw' : 'ro',
    description: row.description || '',
    enabled: Boolean(row.enabled),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

export function mapJobRecord(row: JobRow): JobRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description || '',
    tags: JSON.parse(row.tagsJson || '[]') as string[],
    runtime: row.runtime as JobRuntime,
    status: row.status as JobRecord['status'],
    cronExpression: row.cronExpression,
    timezone: row.timezone,
    workingDir: row.workingDir,
    timeoutSeconds: row.timeoutSeconds,
    maxRetries: row.maxRetries,
    retryBackoffSec: row.retryBackoffSec,
    concurrencyPolicy: row.concurrencyPolicy as JobRecord['concurrencyPolicy'],
    misfirePolicy: (row.misfirePolicy === 'RUN_ONCE' || row.misfirePolicy === 'CATCH_UP'
      ? row.misfirePolicy
      : 'SKIP') as JobRecord['misfirePolicy'],
    misfireGraceSec: row.misfireGraceSec,
    holidayCalendar: (row.holidayCalendar === 'IT' || row.holidayCalendar === 'US' || row.holidayCalendar === 'EU'
      ? row.holidayCalendar
      : 'none') as JobRecord['holidayCalendar'],
    blackoutWindows: JSON.parse(row.blackoutWindowsJson || '[]') as JobRecord['blackoutWindows'],
    expectedExitCode: row.expectedExitCode,
    secretKeys: JSON.parse(row.secretKeysJson || '[]') as string[],
    isolationMode: (row.isolationMode === 'docker' ? 'docker' : 'local') as IsolationMode,
    containerImage: row.containerImage,
    memoryLimitMb: row.memoryLimitMb,
    cpuLimit: row.cpuLimit,
    networkMode: (row.networkMode === 'bridge' ? 'bridge' : 'none') as ContainerNetworkMode,
    allowedMountIds: JSON.parse(row.allowedMountIdsJson || '[]') as string[],
    targetAgentTag: row.targetAgentTag,
    currentVersion: row.currentVersion,
    scriptBody: row.scriptBody,
    httpUrl: row.httpUrl,
    httpMethod: row.httpMethod,
    httpHeaders: JSON.parse(row.httpHeadersJson || '{}') as Record<string, string>,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    lastRunStatus: row.lastRunStatus ? (row.lastRunStatus as RunStatus) : null,
    avgDurationMs: row.avgDurationMs,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapRunRecord(
  row: JobRunRow & { jobName?: string; jobRuntime?: string }
): JobRunRecord {
  return {
    id: row.id,
    jobId: row.jobId,
    jobName: row.jobName,
    jobRuntime: row.jobRuntime ? (row.jobRuntime as JobRuntime) : undefined,
    version: row.version,
    trigger: row.trigger as RunTrigger,
    status: row.status as RunStatus,
    dryRun: Boolean(row.dryRun),
    exitCode: row.exitCode,
    durationMs: row.durationMs,
    worker: row.worker,
    executionMode: (row.executionMode === 'docker-ephemeral' ||
    row.executionMode === 'remote-agent' ||
    row.executionMode === 'native-connector'
      ? row.executionMode
      : 'local-sandbox') as ExecutionMode,
    fallbackReason: row.fallbackReason,
    agentId: row.agentId,
    pid: row.pid,
    attempt: row.attempt,
    maxAttempts: row.maxAttempts,
    errorMessage: row.errorMessage,
    envOverrides: JSON.parse(row.envOverridesJson || '{}') as Record<string, string>,
    workflowRunId: row.workflowRunId,
    correlationId: row.correlationId,
    callbackUrl: row.callbackUrl,
    traceId: row.traceId,
    spanId: row.spanId,
    logStorageBackend: row.logStorageBackend === 'garage' ? 'garage' : 'db',
    logObjectKey: row.logObjectKey,
    logCompressedBytes: row.logCompressedBytes,
    logLineCount: row.logLineCount,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

// Backwards-compatible aliases for route modules
export const mapAllowedMountRow = mapAllowedMountRecord;
export const mapJobRow = mapJobRecord;
export const mapRunRow = mapRunRecord;
