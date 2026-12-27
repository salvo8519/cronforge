import crypto from 'node:crypto';
import type { ControlPlaneDb } from './db.js';
import { MAX_DB_ARTIFACT_BYTES } from './db/repositories/resultsRepo.js';
import type { GarageStorageService } from './garageStorage.js';
import type { JetStreamMeshService } from './jetstream.js';
import { logger } from './logger.js';
import { assertSafeOutboundUrl } from './security.js';
import type { JobRecord, JobRunRecord as RunRecord, RunStatus } from './types.js';
import type { WebhookService } from './webhooks.js';
import type { XcomService } from './xcom.js';

export type ResultDeliveryState = 'PENDING' | 'READY' | 'CONSUMED' | 'FAILED' | 'EXPIRED';

export type StateEventType =
  | 'run.queued'
  | 'run.started'
  | 'run.succeeded'
  | 'run.failed'
  | 'run.timed_out'
  | 'run.killed'
  | 'result.ready'
  | 'result.consumed'
  | 'result.expired';

export interface ClaimCheckArtifactDescriptor {
  artifactId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storage: 'garage_s3' | 'postgres' | 'local';
  objectKey: string;
  downloadUrl: string;
  presignedUrl: string | null;
  presignedExpiresAt: string | null;
  downloadCount: number;
  expiresAt: string;
  createdAt: string;
}

export interface VersionedResultEnvelopeV1 {
  schemaVersion: 'cronforge.result.v1';
  dataSchema: string | null;
  delivery: {
    state: ResultDeliveryState;
    fetchedCount: number;
    firstFetchedAt: string | null;
    lastFetchedAt: string | null;
    acknowledgedAt: string | null;
    acknowledgedBy: string | null;
    ackNote: string | null;
    expiresAt: string;
  };
  execution: {
    runId: string;
    jobId: string;
    jobName: string | null;
    jobVersion: number;
    correlationId: string | null;
    idempotencyKey: string | null;
    workflowRunId: string | null;
    status: RunStatus;
    terminal: boolean;
    exitCode: number | null;
    durationMs: number | null;
    worker: string;
    executionMode: string;
    attempt: number;
    maxAttempts: number;
    traceId: string | null;
    startedAt: string;
    finishedAt: string | null;
    errorMessage: string | null;
  };
  output: {
    summary: string | null;
    data: Record<string, unknown>;
    artifacts: ClaimCheckArtifactDescriptor[];
    logsTail: Array<{ ts: string; stream: string; line: string }>;
  };
  integrity: {
    sha256: string;
  };
}

export interface OutboxEventRecord {
  id: string;
  eventType: StateEventType;
  schemaVersion: 'cronforge.event.v1';
  runId: string | null;
  jobId: string | null;
  correlationId: string | null;
  fromState: string | null;
  toState: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'DISPATCHED' | 'FAILED';
  attempts: number;
  dispatchedSinks: string[];
  lastError: string | null;
  dispatchedAt: string | null;
  createdAt: string;
}

export interface StateRuleCondition {
  field: string;
  operator: '==' | '!=' | '>' | '>=' | '<' | '<=' | 'exists' | 'contains';
  value?: string | number | boolean | null;
}

export interface StateTransitionRuleRecord {
  id: string;
  name: string;
  enabled: boolean;
  eventType: StateEventType | '*';
  jobIdFilter: string | null;
  tagFilter: string | null;
  condition: StateRuleCondition | null;
  actionType: 'TRIGGER_JOB' | 'WEBHOOK_PUSH' | 'AUDIT_NOTE';
  actionConfig: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface EventSinkStatus {
  name: string;
  kind: 'nats_jetstream' | 'kafka_rest_proxy' | 'internal_state_rules';
  enabled: boolean;
  status: 'connected' | 'active' | 'standby_unconfigured' | 'error';
  details: Record<string, unknown>;
}

/**
 * Pluggable EventSink contract sitting on top of CronForge's Transactional Outbox.
 */
export interface EventSink {
  readonly name: string;
  readonly kind: EventSinkStatus['kind'];
  isEnabled(): boolean;
  getStatus(): EventSinkStatus | Promise<EventSinkStatus>;
  publish(event: OutboxEventRecord): Promise<boolean>;
}

class NatsJetStreamEventSink implements EventSink {
  public readonly name = 'nats-jetstream';
  public readonly kind = 'nats_jetstream' as const;

  constructor(private readonly jetstream: JetStreamMeshService) {}

  public isEnabled(): boolean {
    return this.jetstream.isConnected();
  }

  public async getStatus(): Promise<EventSinkStatus> {
    const connected = this.jetstream.isConnected();
    return {
      name: this.name,
      kind: this.kind,
      enabled: connected,
      status: connected ? 'connected' : 'standby_unconfigured',
      details: {
        natsUrl: await this.jetstream.getNatsUrl(),
        subjectPattern: 'cronforge.events.<eventType>',
      },
    };
  }

  public async publish(event: OutboxEventRecord): Promise<boolean> {
    if (!this.isEnabled()) return false;
    return this.jetstream.publishStateEvent(event.eventType, {
      id: event.id,
      schemaVersion: event.schemaVersion,
      eventType: event.eventType,
      runId: event.runId,
      jobId: event.jobId,
      correlationId: event.correlationId,
      fromState: event.fromState,
      toState: event.toState,
      payload: event.payload,
      createdAt: event.createdAt,
    });
  }
}

class KafkaRestEventSink implements EventSink {
  public readonly name = 'kafka-adapter';
  public readonly kind = 'kafka_rest_proxy' as const;

  private getRestProxyUrl(): string {
    return (process.env.KAFKA_REST_PROXY_URL || '').trim();
  }

  private getTopicPrefix(): string {
    return (process.env.KAFKA_TOPIC_PREFIX || 'cronforge.events').trim();
  }

  private getClientId(): string {
    return (process.env.KAFKA_CLIENT_ID || 'cronforge-control-plane').trim();
  }

  public isEnabled(): boolean {
    return this.getRestProxyUrl().length > 0;
  }

  public getStatus(): EventSinkStatus {
    const url = this.getRestProxyUrl();
    return {
      name: this.name,
      kind: this.kind,
      enabled: Boolean(url),
      status: url ? 'active' : 'standby_unconfigured',
      details: {
        mode: 'pluggable-kafka-rest-proxy',
        configured: Boolean(url),
        topicPrefix: this.getTopicPrefix(),
        clientId: this.getClientId(),
        hardDependency: false,
      },
    };
  }

  public async publish(event: OutboxEventRecord): Promise<boolean> {
    const baseUrl = this.getRestProxyUrl();
    if (!baseUrl) return false;
    const topicSuffix = event.eventType.replace(/[^a-zA-Z0-9._-]/g, '_');
    const topic = `${this.getTopicPrefix()}.${topicSuffix}`;
    const targetUrl = `${baseUrl.replace(/\/+$/, '')}/topics/${encodeURIComponent(topic)}`;
    const safeUrl = await assertSafeOutboundUrl(targetUrl);

    const res = await fetch(safeUrl.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/vnd.kafka.json.v2+json',
        'X-CronForge-Client-Id': this.getClientId(),
      },
      body: JSON.stringify({
        records: [
          {
            key: event.correlationId || event.runId || event.id,
            value: {
              id: event.id,
              schemaVersion: event.schemaVersion,
              eventType: event.eventType,
              runId: event.runId,
              jobId: event.jobId,
              correlationId: event.correlationId,
              fromState: event.fromState,
              toState: event.toState,
              payload: event.payload,
              createdAt: event.createdAt,
            },
          },
        ],
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`Kafka REST proxy redirect rejected (${res.status})`);
    }
    if (!res.ok) {
      throw new Error(`Kafka REST proxy HTTP ${res.status}`);
    }
    return true;
  }
}

function sha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function redactRecursive(value: unknown, redactList: string[]): unknown {
  if (!redactList.length) return value;
  if (typeof value === 'string') {
    let out = value;
    for (const secret of redactList) {
      if (secret && secret.length >= 3) {
        out = out.split(secret).join('***REDACTED***');
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRecursive(item, redactList));
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      clean[k] = redactRecursive(v, redactList);
    }
    return clean;
  }
  return value;
}

function getNestedField(obj: Record<string, unknown>, fieldPath: string): unknown {
  const parts = fieldPath.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const p of parts) {
    if (p === '__proto__' || p === 'constructor' || p === 'prototype') {
      return undefined;
    }
    if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, p)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      return undefined;
    }
  }
  return cur;
}

function evaluateCondition(payload: Record<string, unknown>, condition: StateRuleCondition | null): boolean {
  if (!condition) return true;
  const actual = getNestedField(payload, condition.field);
  const expected = condition.value;
  switch (condition.operator) {
    case 'exists':
      return actual !== undefined && actual !== null;
    case '==':
      return actual === expected;
    case '!=':
      return actual !== expected;
    case '>':
      return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case '>=':
      return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
    case '<':
      return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case '<=':
      return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
    case 'contains':
      return typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected);
    default:
      return false;
  }
}

export type JobRuleTriggerFn = (
  jobId: string,
  options: {
    correlationId?: string;
    workflowRunId?: string;
    envOverrides: Record<string, string>;
    actorEmail: string;
  }
) => Promise<RunRecord>;

export class ResultDeliveryService {
  private readonly sinks: EventSink[];
  private triggerJobCallback: JobRuleTriggerFn | null = null;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly garage: GarageStorageService,
    jetstream: JetStreamMeshService,
    private readonly xcom: XcomService,
    private readonly webhooks: WebhookService
  ) {
    this.sinks = [new NatsJetStreamEventSink(jetstream), new KafkaRestEventSink()];
  }

  public attachJobTrigger(fn: JobRuleTriggerFn): void {
    this.triggerJobCallback = fn;
  }

  public registerSink(sink: EventSink): void {
    this.sinks.push(sink);
  }

  public async getEventSinksStatus(): Promise<EventSinkStatus[]> {
    const activeRulesCount = await this.store.repos.results.countEnabledRules();
    const externalStatuses = await Promise.all(this.sinks.map((s) => Promise.resolve(s.getStatus())));

    return [
      {
        name: 'internal-state-actions',
        kind: 'internal_state_rules',
        enabled: true,
        status: 'active',
        details: {
          activeRulesCount,
          supportedActions: ['TRIGGER_JOB', 'WEBHOOK_PUSH', 'AUDIT_NOTE'],
          backedBy: 'transactional-outbox',
        },
      },
      ...externalStatuses,
    ];
  }

  private getDefaultTtlSeconds(): number {
    const parsed = Number(process.env.RESULT_DEFAULT_TTL_SEC || 7 * 24 * 3600);
    return Number.isFinite(parsed) && parsed >= 60 ? Math.round(parsed) : 7 * 24 * 3600;
  }

  public async findIdempotentRunId(jobId: string, idempotencyKey: string): Promise<string | null> {
    const row = await this.store.repos.results.getResultByIdempotencyKey(jobId, idempotencyKey);
    return row ? row.runId : null;
  }

  public async registerPendingResult(params: {
    runId: string;
    jobId: string;
    correlationId?: string | null;
    idempotencyKey?: string | null;
    dataSchema?: string | null;
    ttlSeconds?: number;
    includeOutputInCallback?: boolean;
  }): Promise<void> {
    const now = new Date();
    const ttl = Math.min(30 * 24 * 3600, Math.max(60, params.ttlSeconds ?? this.getDefaultTtlSeconds()));
    const expiresAt = new Date(now.getTime() + ttl * 1000);

    await this.store.repos.results.upsertPendingResult({
      runId: params.runId,
      jobId: params.jobId,
      correlationId: params.correlationId ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
      schemaVersion: 'cronforge.result.v1',
      dataSchema: params.dataSchema ?? null,
      resultState: 'PENDING',
      includeOutputInCallback: params.includeOutputInCallback ? 1 : 0,
      fetchedCount: 0,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
  }

  private async extractStructuredOutput(
    run: RunRecord,
    logs: Array<{ ts: string; stream: string; line: string }>,
    redactList: string[]
  ): Promise<Record<string, unknown>> {
    const data: Record<string, unknown> = {};

    // 1. Pull typed XCom entries produced by this run
    const entries = await this.xcom.listByRun(run.id);
    for (const entry of entries) {
      data[entry.key] = entry.value;
    }

    // 2. Parse structured JSON stdout lines (last valid JSON object emitted on stdout)
    for (let i = logs.length - 1; i >= 0; i -= 1) {
      const l = logs[i];
      if (l.stream !== 'stdout') continue;
      const trimmed = l.line.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            Object.assign(data, parsed);
            break;
          }
        } catch {
          // Non-JSON stdout line
        }
      }
    }

    return redactRecursive(data, redactList) as Record<string, unknown>;
  }

  public async finalizeRunResult(params: {
    run: RunRecord;
    job: JobRecord;
    status: RunStatus;
    exitCode: number | null;
    durationMs: number;
    errorMessage: string | null;
    finishedAt: string;
    redactList: string[];
  }): Promise<{ envelope: VersionedResultEnvelopeV1; includeOutputInCallback: boolean }> {
    const { run, job, status, exitCode, durationMs, errorMessage, finishedAt, redactList } = params;

    await this.registerPendingResult({
      runId: run.id,
      jobId: job.id,
      correlationId: run.correlationId,
    });

    const rawLogs = await this.store.repos.jobs.listRecentRunLogsTail(run.id, 40);
    const logsTail = rawLogs.map((l) => ({
      ts: l.ts,
      stream: l.stream,
      line: String(redactRecursive(l.line, redactList)),
    }));

    const structuredData = await this.extractStructuredOutput(run, logsTail, redactList);
    const resultState: ResultDeliveryState = status === 'SUCCESS' ? 'READY' : 'FAILED';
    const summary =
      status === 'SUCCESS'
        ? `Job "${job.name}" completed successfully in ${durationMs}ms (exitCode=${exitCode ?? 0})`
        : `Job "${job.name}" ended with ${status}: ${errorMessage ?? `exitCode=${exitCode ?? 'unknown'}`}`;

    const artifacts = await this.listArtifactDescriptors(run.id, false);
    const outputBlock = {
      summary,
      data: structuredData,
      artifacts,
      logsTail,
    };
    const outputSha256 = sha256Hex(JSON.stringify(outputBlock));
    const now = new Date();

    const runEventType: StateEventType =
      status === 'SUCCESS'
        ? 'result.ready'
        : status === 'TIMEOUT'
          ? 'run.timed_out'
          : status === 'KILLED'
            ? 'run.killed'
            : 'run.failed';

    const outboxId = `evt_${crypto.randomBytes(8).toString('hex')}`;
    const eventPayload: Record<string, unknown> = {
      schemaVersion: 'cronforge.result.v1',
      runId: run.id,
      jobId: job.id,
      jobName: job.name,
      jobTags: job.tags,
      correlationId: run.correlationId ?? null,
      workflowRunId: run.workflowRunId ?? null,
      status,
      resultState,
      exitCode,
      durationMs,
      outputSha256,
      artifactCount: artifacts.length,
      data: structuredData,
      summary,
      finishedAt,
      resultUrl: `/api/v1/runs/${run.id}/result`,
      ackUrl: `/api/v1/runs/${run.id}/result/ack`,
    };

    // Atomic Transactional Outbox write: update run_results + enqueue state_outbox_events together
    await this.store.repos.results.finalizeResultWithOutbox({
      runId: run.id,
      resultState,
      summary,
      outputJson: JSON.stringify(structuredData),
      outputSha256,
      now,
      outbox: {
        id: outboxId,
        eventType: runEventType,
        schemaVersion: 'cronforge.event.v1',
        runId: run.id,
        jobId: job.id,
        correlationId: run.correlationId ?? null,
        fromState: 'PENDING',
        toState: resultState,
        payloadJson: JSON.stringify(eventPayload),
        status: 'PENDING',
        attempts: 0,
        dispatchedSinksJson: '[]',
        createdAt: now,
      },
    });

    // Dispatch outbox asynchronously (non-blocking for executor completion)
    void this.dispatchOutboxEventById(outboxId, run.envOverrides).catch((err) => {
      logger.warn({ err, outboxId, runId: run.id }, 'Async outbox event dispatch failed');
    });

    const metaRow = await this.store.repos.results.getResultByRunId(run.id);
    const envelope = await this.buildResultEnvelope(run, { includePresigned: false, incrementFetch: false });
    return {
      envelope: envelope!,
      includeOutputInCallback: Boolean(metaRow?.includeOutputInCallback),
    };
  }

  /**
   * Stores an artifact in Garage S3 (up to 10 MiB) or, when S3 is not configured,
   * directly in PostgreSQL `run_artifacts.payload_bytes` (up to 2 MiB) so artifacts
   * remain accessible across all API replicas with zero local-disk dependency.
   */
  public async storeArtifact(params: {
    run: RunRecord;
    name: string;
    mimeType: string;
    content: Buffer;
    ttlSeconds?: number;
    actorId: string;
    actorEmail: string;
    ipAddress?: string;
  }): Promise<ClaimCheckArtifactDescriptor> {
    const maxS3Bytes = 10 * 1024 * 1024;
    if (params.content.length > maxS3Bytes) {
      throw new Error(`Artifact exceeds maximum allowed size (${maxS3Bytes} bytes)`);
    }

    const artifactId = `art_${crypto.randomBytes(8).toString('hex')}`;
    const sha256 = sha256Hex(params.content);
    const now = new Date();
    const ttl = Math.min(30 * 24 * 3600, Math.max(60, params.ttlSeconds ?? this.getDefaultTtlSeconds()));
    const expiresAt = new Date(now.getTime() + ttl * 1000);

    let storageBackend: 'garage_s3' | 'postgres' = 'postgres';
    let objectKey: string;
    let payloadBytes: Buffer | null = null;

    if (this.garage.isReady()) {
      const uploaded = await this.garage.putArtifactObject(
        params.run.id,
        artifactId,
        params.name,
        params.content,
        params.mimeType
      );
      storageBackend = 'garage_s3';
      objectKey = uploaded.objectKey;
    } else {
      if (params.content.length > MAX_DB_ARTIFACT_BYTES) {
        throw new Error(
          `Artifact (${params.content.length} bytes) exceeds the ${MAX_DB_ARTIFACT_BYTES} byte PostgreSQL storage limit; configure Garage S3 for larger artifacts`
        );
      }
      storageBackend = 'postgres';
      objectKey = `pg://${artifactId}`;
      payloadBytes = params.content;
    }

    await this.store.repos.results.insertArtifact({
      id: artifactId,
      runId: params.run.id,
      jobId: params.run.jobId,
      name: params.name,
      mimeType: params.mimeType,
      sizeBytes: params.content.length,
      sha256,
      storageBackend,
      objectKey,
      payloadBytes,
      downloadCount: 0,
      expiresAt,
      createdAt: now,
    });

    await this.store.appendAudit({
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      action: 'ARTIFACT_STORED',
      resourceType: 'run_artifact',
      resourceId: artifactId,
      details: {
        runId: params.run.id,
        jobId: params.run.jobId,
        name: params.name,
        sizeBytes: params.content.length,
        sha256,
        storageBackend,
      },
      ipAddress: params.ipAddress,
    });

    const list = await this.listArtifactDescriptors(params.run.id, true);
    return list.find((a) => a.artifactId === artifactId)!;
  }

  public async listArtifactDescriptors(
    runId: string,
    includePresigned: boolean
  ): Promise<ClaimCheckArtifactDescriptor[]> {
    const rows = await this.store.repos.results.listArtifactsByRun(runId);

    return rows.map((r) => {
      const storage: ClaimCheckArtifactDescriptor['storage'] =
        r.storageBackend === 'garage_s3'
          ? 'garage_s3'
          : r.storageBackend === 'postgres'
            ? 'postgres'
            : 'local';
      const presigned =
        includePresigned && storage === 'garage_s3'
          ? this.garage.createPresignedArtifactUrl(r.objectKey, undefined, r.name)
          : null;

      return {
        artifactId: r.id,
        name: r.name,
        mimeType: r.mimeType,
        sizeBytes: r.sizeBytes,
        sha256: r.sha256,
        storage,
        objectKey: r.objectKey,
        downloadUrl: `/api/v1/runs/${runId}/artifacts/${r.id}/download`,
        presignedUrl: presigned?.url ?? null,
        presignedExpiresAt: presigned?.expiresAt ?? null,
        downloadCount: r.downloadCount,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      };
    });
  }

  public async resolveArtifactDownload(params: {
    runId: string;
    artifactId: string;
    mode: 'stream' | 'presign';
    actorId: string;
    actorEmail: string;
    ipAddress?: string;
  }): Promise<
    | { ok: false; status: number; code: string; message: string }
    | {
        ok: true;
        mode: 'presign';
        descriptor: ClaimCheckArtifactDescriptor;
        presignedUrl: string;
        presignedExpiresAt: string;
      }
    | {
        ok: true;
        mode: 'stream';
        descriptor: ClaimCheckArtifactDescriptor;
        content: Buffer;
      }
  > {
    const row = await this.store.repos.results.getArtifactById(params.artifactId);
    if (!row || row.runId !== params.runId) {
      return { ok: false, status: 404, code: 'ARTIFACT_NOT_FOUND', message: 'Artifact not found for this run' };
    }

    if (Date.now() > new Date(row.expiresAt).getTime()) {
      return { ok: false, status: 410, code: 'ARTIFACT_EXPIRED', message: 'Artifact TTL has expired' };
    }

    const storage: ClaimCheckArtifactDescriptor['storage'] =
      row.storageBackend === 'garage_s3'
        ? 'garage_s3'
        : row.storageBackend === 'postgres'
          ? 'postgres'
          : 'local';

    await this.store.repos.results.incrementArtifactDownload(params.artifactId, new Date());

    await this.store.appendAudit({
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      action: 'ARTIFACT_DOWNLOADED',
      resourceType: 'run_artifact',
      resourceId: params.artifactId,
      details: {
        runId: params.runId,
        name: row.name,
        storage,
        mode: params.mode,
      },
      ipAddress: params.ipAddress,
    });

    const list = await this.listArtifactDescriptors(params.runId, storage === 'garage_s3');
    const descriptor = list.find((a) => a.artifactId === params.artifactId)!;

    if (params.mode === 'presign') {
      if (storage !== 'garage_s3' || !descriptor.presignedUrl || !descriptor.presignedExpiresAt) {
        return {
          ok: false,
          status: 400,
          code: 'PRESIGN_UNAVAILABLE',
          message: 'Pre-signed S3 URLs are available when the artifact is stored on Deuxfleurs Garage S3',
        };
      }
      return {
        ok: true,
        mode: 'presign',
        descriptor,
        presignedUrl: descriptor.presignedUrl,
        presignedExpiresAt: descriptor.presignedExpiresAt,
      };
    }

    let content: Buffer;
    if (storage === 'garage_s3') {
      content = await this.garage.getArtifactObject(row.objectKey);
    } else if (row.payloadBytes) {
      content = Buffer.isBuffer(row.payloadBytes) ? row.payloadBytes : Buffer.from(row.payloadBytes);
    } else {
      return { ok: false, status: 404, code: 'ARTIFACT_BLOB_MISSING', message: 'Artifact payload no longer present' };
    }

    const actualSha = sha256Hex(content);
    if (actualSha !== row.sha256) {
      return {
        ok: false,
        status: 500,
        code: 'ARTIFACT_INTEGRITY_MISMATCH',
        message: 'Artifact SHA-256 integrity verification failed',
      };
    }

    return { ok: true, mode: 'stream', descriptor, content };
  }

  public async buildResultEnvelope(
    run: RunRecord,
    options: { includePresigned?: boolean; incrementFetch?: boolean } = {}
  ): Promise<VersionedResultEnvelopeV1 | null> {
    let row = await this.store.repos.results.getResultByRunId(run.id);

    if (!row) {
      await this.registerPendingResult({ runId: run.id, jobId: run.jobId, correlationId: run.correlationId });
      row = await this.store.repos.results.getResultByRunId(run.id);
      if (!row) return null;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    let state = row.resultState as ResultDeliveryState;
    const expiresAt = row.expiresAt;
    const terminal = run.status !== 'QUEUED' && run.status !== 'RUNNING';

    if (state !== 'EXPIRED' && Date.now() > new Date(expiresAt).getTime()) {
      const prev = state;
      state = 'EXPIRED';
      await this.store.repos.results.updateResult(run.id, { resultState: 'EXPIRED', updatedAt: now });
      await this.enqueueOutboxEvent({
        eventType: 'result.expired',
        runId: run.id,
        jobId: run.jobId,
        correlationId: run.correlationId,
        fromState: prev,
        toState: 'EXPIRED',
        payload: { runId: run.id, jobId: run.jobId, correlationId: run.correlationId, expiresAt },
      });
    } else if (state === 'PENDING' && terminal) {
      state = run.status === 'SUCCESS' ? 'READY' : 'FAILED';
    }

    let fetchedCount = row.fetchedCount;
    let firstFetchedAt = row.firstFetchedAt;
    let lastFetchedAt = row.lastFetchedAt;

    if (options.incrementFetch && state !== 'PENDING') {
      fetchedCount += 1;
      firstFetchedAt = firstFetchedAt ?? nowIso;
      lastFetchedAt = nowIso;
      await this.store.repos.results.incrementFetchCount(run.id, now);
    }

    const [logsTail, artifacts] = await Promise.all([
      this.store.repos.jobs.listRecentRunLogsTail(run.id, 40),
      this.listArtifactDescriptors(run.id, Boolean(options.includePresigned)),
    ]);

    const parsedData = row.outputJson ? (JSON.parse(row.outputJson) as Record<string, unknown>) : {};
    const summary = row.summary;

    const outputBlock = {
      summary,
      data: parsedData,
      artifacts,
      logsTail,
    };
    const integritySha = row.outputSha256 ?? sha256Hex(JSON.stringify(outputBlock));

    return {
      schemaVersion: 'cronforge.result.v1',
      dataSchema: row.dataSchema,
      delivery: {
        state,
        fetchedCount,
        firstFetchedAt,
        lastFetchedAt,
        acknowledgedAt: row.acknowledgedAt,
        acknowledgedBy: row.acknowledgedBy,
        ackNote: row.ackNote,
        expiresAt,
      },
      execution: {
        runId: run.id,
        jobId: run.jobId,
        jobName: run.jobName ?? null,
        jobVersion: run.version,
        correlationId: run.correlationId ?? row.correlationId,
        idempotencyKey: row.idempotencyKey,
        workflowRunId: run.workflowRunId ?? null,
        status: run.status,
        terminal,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        worker: run.worker,
        executionMode: run.executionMode,
        attempt: run.attempt,
        maxAttempts: run.maxAttempts,
        traceId: run.traceId ?? null,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        errorMessage: run.errorMessage,
      },
      output: outputBlock,
      integrity: {
        sha256: integritySha,
      },
    };
  }

  public async acknowledgeResult(params: {
    run: RunRecord;
    actorId: string;
    actorEmail: string;
    note?: string;
    ipAddress?: string;
  }): Promise<
    | { ok: true; envelope: VersionedResultEnvelopeV1; alreadyConsumed: boolean }
    | { ok: false; status: number; code: string; message: string }
  > {
    const existing = await this.buildResultEnvelope(params.run, { includePresigned: false, incrementFetch: false });
    if (!existing) {
      return { ok: false, status: 404, code: 'RESULT_NOT_FOUND', message: 'Result record not found' };
    }
    if (existing.delivery.state === 'PENDING') {
      return {
        ok: false,
        status: 409,
        code: 'RESULT_NOT_READY',
        message: 'Cannot acknowledge a result while execution is still running',
      };
    }
    if (existing.delivery.state === 'EXPIRED') {
      return { ok: false, status: 410, code: 'RESULT_EXPIRED', message: 'Cannot acknowledge an expired result' };
    }
    if (existing.delivery.state === 'CONSUMED') {
      return { ok: true, envelope: existing, alreadyConsumed: true };
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const outboxId = `evt_${crypto.randomBytes(8).toString('hex')}`;
    const prevState = existing.delivery.state;

    const jobRow = await this.store.repos.jobs.getJobById(params.run.jobId);

    const eventPayload: Record<string, unknown> = {
      schemaVersion: 'cronforge.result.v1',
      runId: params.run.id,
      jobId: params.run.jobId,
      jobName: jobRow?.name ?? params.run.jobName ?? null,
      jobTags: jobRow ? (JSON.parse(jobRow.tagsJson || '[]') as string[]) : [],
      correlationId: existing.execution.correlationId,
      acknowledgedBy: params.actorEmail,
      acknowledgedAt: nowIso,
      ackNote: params.note ?? null,
      data: existing.output.data,
      outputSha256: existing.integrity.sha256,
    };

    await this.store.repos.results.acknowledgeResultWithOutbox({
      runId: params.run.id,
      acknowledgedAt: now,
      acknowledgedBy: params.actorEmail,
      ackNote: params.note ?? null,
      outbox: {
        id: outboxId,
        eventType: 'result.consumed',
        schemaVersion: 'cronforge.event.v1',
        runId: params.run.id,
        jobId: params.run.jobId,
        correlationId: existing.execution.correlationId,
        fromState: prevState,
        toState: 'CONSUMED',
        payloadJson: JSON.stringify(eventPayload),
        status: 'PENDING',
        attempts: 0,
        dispatchedSinksJson: '[]',
        createdAt: now,
      },
    });

    await this.store.appendAudit({
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      action: 'RESULT_ACKNOWLEDGED',
      resourceType: 'run_result',
      resourceId: params.run.id,
      details: {
        jobId: params.run.jobId,
        correlationId: existing.execution.correlationId,
        fromState: prevState,
        toState: 'CONSUMED',
        note: params.note ?? null,
      },
      ipAddress: params.ipAddress,
    });

    await this.dispatchOutboxEventById(outboxId, params.run.envOverrides);

    const updated = (await this.buildResultEnvelope(params.run, { includePresigned: false, incrementFetch: false }))!;
    return { ok: true, envelope: updated, alreadyConsumed: false };
  }

  public async findLatestRunIdByCorrelation(correlationId: string): Promise<string | null> {
    const results = await this.store.repos.results.listResultsByCorrelation(correlationId, 1);
    if (results[0]) return results[0].runId;
    return this.store.repos.jobs.findLatestRunIdByCorrelation(correlationId);
  }

  private async enqueueOutboxEvent(params: {
    eventType: StateEventType;
    runId?: string | null;
    jobId?: string | null;
    correlationId?: string | null;
    fromState?: string | null;
    toState: string;
    payload: Record<string, unknown>;
  }): Promise<string> {
    const id = `evt_${crypto.randomBytes(8).toString('hex')}`;
    await this.store.repos.results.insertOutboxEvent({
      id,
      eventType: params.eventType,
      schemaVersion: 'cronforge.event.v1',
      runId: params.runId ?? null,
      jobId: params.jobId ?? null,
      correlationId: params.correlationId ?? null,
      fromState: params.fromState ?? null,
      toState: params.toState,
      payloadJson: JSON.stringify(params.payload),
      status: 'PENDING',
      attempts: 0,
      dispatchedSinksJson: '[]',
      createdAt: new Date(),
    });
    void this.dispatchOutboxEventById(id).catch((err) => {
      logger.warn({ err, outboxId: id }, 'Background outbox event dispatch failed');
    });
    return id;
  }

  public async dispatchOutboxEventById(
    eventId: string,
    originEnvOverrides: Record<string, string> = {}
  ): Promise<void> {
    const row = await this.store.repos.results.getOutboxEventById(eventId);
    if (!row) return;

    const event = this.mapOutboxRepoRow(row);
    const dispatchedSinks: string[] = [];
    const errors: string[] = [];

    // 1. Evaluate internal Event-Driven State-Transition Actions
    const allRules = await this.listRules();
    const rules = allRules.filter((r) => r.enabled && (r.eventType === '*' || r.eventType === event.eventType));
    const currentDepth = Number(originEnvOverrides.__CF_STATE_RULE_DEPTH ?? '0') || 0;

    for (const rule of rules) {
      if (rule.jobIdFilter && rule.jobIdFilter !== event.jobId) continue;
      if (rule.tagFilter) {
        const tags = Array.isArray(event.payload.jobTags) ? (event.payload.jobTags as string[]) : [];
        if (!tags.includes(rule.tagFilter)) continue;
      }
      if (!evaluateCondition(event.payload, rule.condition)) continue;

      try {
        if (rule.actionType === 'TRIGGER_JOB') {
          const targetJobId = String(rule.actionConfig.targetJobId ?? '').trim();
          if (targetJobId && this.triggerJobCallback && currentDepth < 2) {
            await this.triggerJobCallback(targetJobId, {
              correlationId: event.correlationId ?? undefined,
              envOverrides: {
                CF_SOURCE_EVENT_ID: event.id,
                CF_SOURCE_EVENT_TYPE: event.eventType,
                CF_SOURCE_RUN_ID: event.runId ?? '',
                CF_SOURCE_CORRELATION_ID: event.correlationId ?? '',
                __CF_STATE_RULE_DEPTH: String(currentDepth + 1),
              },
              actorEmail: `state-rule:${rule.name}`,
            });
            dispatchedSinks.push(`rule:${rule.id}:trigger_job:${targetJobId}`);
          }
        } else if (rule.actionType === 'WEBHOOK_PUSH') {
          const targetUrl = String(rule.actionConfig.url ?? '').trim();
          if (targetUrl) {
            const safe = await assertSafeOutboundUrl(targetUrl);
            await this.webhooks.deliverRunCallback(safe.toString(), {
              eventId: event.id,
              eventType: event.eventType,
              schemaVersion: event.schemaVersion,
              ruleId: rule.id,
              ruleName: rule.name,
              ...event.payload,
            });
            dispatchedSinks.push(`rule:${rule.id}:webhook`);
          }
        } else if (rule.actionType === 'AUDIT_NOTE') {
          await this.store.appendAudit({
            actorId: 'system-state-rule',
            actorEmail: `state-rule:${rule.name}`,
            action: 'STATE_TRANSITION_ACTION',
            resourceType: 'state_outbox_event',
            resourceId: event.id,
            details: {
              ruleId: rule.id,
              eventType: event.eventType,
              runId: event.runId,
              note: String(rule.actionConfig.message ?? `Rule "${rule.name}" matched ${event.eventType}`),
            },
          });
          dispatchedSinks.push(`rule:${rule.id}:audit`);
        }
      } catch (err) {
        errors.push(`rule:${rule.id}:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Forward to enabled pluggable EventSinks (NATS JetStream native, Kafka REST Proxy optional)
    for (const sink of this.sinks) {
      if (!sink.isEnabled()) continue;
      try {
        const ok = await sink.publish(event);
        if (ok) dispatchedSinks.push(sink.name);
      } catch (err) {
        errors.push(`${sink.name}:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const finalStatus = errors.length > 0 && dispatchedSinks.length === 0 ? 'FAILED' : 'DISPATCHED';
    await this.store.repos.results.incrementOutboxAndUpdate(event.id, {
      status: finalStatus,
      dispatchedSinksJson: JSON.stringify(dispatchedSinks),
      lastError: errors.length > 0 ? errors.join('; ').slice(0, 1000) : null,
      dispatchedAt: new Date(),
    });
  }

  public async listOutboxEvents(limit = 50, eventType?: string): Promise<OutboxEventRecord[]> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = await this.store.repos.results.listOutboxEvents({
      limit: safeLimit,
      eventType,
    });
    return rows.map((r) => this.mapOutboxRepoRow(r));
  }

  public async listRules(): Promise<StateTransitionRuleRecord[]> {
    const rows = await this.store.repos.results.listRules();
    return rows.map((r) => this.mapRuleRepoRow(r));
  }

  public async createRule(input: {
    name: string;
    enabled: boolean;
    eventType: StateEventType | '*';
    jobIdFilter?: string | null;
    tagFilter?: string | null;
    condition?: StateRuleCondition | null;
    actionType: 'TRIGGER_JOB' | 'WEBHOOK_PUSH' | 'AUDIT_NOTE';
    actionConfig: Record<string, unknown>;
  }): Promise<StateTransitionRuleRecord> {
    const id = `rule_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();
    await this.store.repos.results.createRule({
      id,
      name: input.name,
      enabled: input.enabled ? 1 : 0,
      eventType: input.eventType,
      jobIdFilter: input.jobIdFilter ?? null,
      tagFilter: input.tagFilter ?? null,
      conditionJson: input.condition ? JSON.stringify(input.condition) : null,
      actionType: input.actionType,
      actionConfigJson: JSON.stringify(input.actionConfig),
      createdAt: now,
      updatedAt: now,
    });
    const created = (await this.store.repos.results.getRuleById(id))!;
    return this.mapRuleRepoRow(created);
  }

  public async deleteRule(ruleId: string): Promise<boolean> {
    return this.store.repos.results.deleteRule(ruleId);
  }

  private mapOutboxRepoRow(row: {
    id: string;
    eventType: string;
    runId: string | null;
    jobId: string | null;
    correlationId: string | null;
    fromState: string | null;
    toState: string;
    payloadJson: string;
    status: string;
    attempts: number;
    dispatchedSinksJson: string;
    lastError: string | null;
    dispatchedAt: string | null;
    createdAt: string;
  }): OutboxEventRecord {
    return {
      id: row.id,
      eventType: row.eventType as StateEventType,
      schemaVersion: 'cronforge.event.v1',
      runId: row.runId,
      jobId: row.jobId,
      correlationId: row.correlationId,
      fromState: row.fromState,
      toState: row.toState,
      payload: JSON.parse(row.payloadJson || '{}') as Record<string, unknown>,
      status: row.status as OutboxEventRecord['status'],
      attempts: row.attempts,
      dispatchedSinks: JSON.parse(row.dispatchedSinksJson || '[]') as string[],
      lastError: row.lastError,
      dispatchedAt: row.dispatchedAt,
      createdAt: row.createdAt,
    };
  }

  private mapRuleRepoRow(row: {
    id: string;
    name: string;
    enabled: number;
    eventType: string;
    jobIdFilter: string | null;
    tagFilter: string | null;
    conditionJson: string | null;
    actionType: string;
    actionConfigJson: string;
    createdAt: string;
    updatedAt: string;
  }): StateTransitionRuleRecord {
    return {
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
      eventType: row.eventType as StateTransitionRuleRecord['eventType'],
      jobIdFilter: row.jobIdFilter,
      tagFilter: row.tagFilter,
      condition: row.conditionJson ? (JSON.parse(row.conditionJson) as StateRuleCondition) : null,
      actionType: row.actionType as StateTransitionRuleRecord['actionType'],
      actionConfig: JSON.parse(row.actionConfigJson || '{}') as Record<string, unknown>,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
