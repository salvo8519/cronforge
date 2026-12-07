import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ControlPlaneDb } from './db.js';
import type { GarageStorageService } from './garageStorage.js';
import type { JetStreamMeshService } from './jetstream.js';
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
  storage: 'garage_s3' | 'local';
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
 * Ships natively with NATS JetStream + Internal State-Transition Actions, and includes a
 * zero-hard-dependency Kafka / Redpanda REST Proxy adapter ready for enterprise event buses.
 */
export interface EventSink {
  readonly name: string;
  readonly kind: EventSinkStatus['kind'];
  isEnabled(): boolean;
  getStatus(): EventSinkStatus;
  publish(event: OutboxEventRecord): Promise<boolean>;
}

class NatsJetStreamEventSink implements EventSink {
  public readonly name = 'nats-jetstream';
  public readonly kind = 'nats_jetstream' as const;

  constructor(private readonly jetstream: JetStreamMeshService) {}

  public isEnabled(): boolean {
    return this.jetstream.isConnected();
  }

  public getStatus(): EventSinkStatus {
    const connected = this.jetstream.isConnected();
    return {
      name: this.name,
      kind: this.kind,
      enabled: connected,
      status: connected ? 'connected' : 'standby_unconfigured',
      details: {
        natsUrl: this.jetstream.getNatsUrl(),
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

/**
 * Zero-hard-dependency Kafka / Redpanda EventSink adapter (HTTP REST Proxy / Pandaproxy compatible).
 * Keeps CronForge lightweight in standalone/on-prem deployments while offering a clean pluggable
 * extension seam for enterprises already running Apache Kafka or Redpanda event buses.
 */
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
  private readonly localArtifactsRoot: string;
  private triggerJobCallback: JobRuleTriggerFn | null = null;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly garage: GarageStorageService,
    jetstream: JetStreamMeshService,
    private readonly xcom: XcomService,
    private readonly webhooks: WebhookService,
    artifactsRoot?: string
  ) {
    this.localArtifactsRoot = path.resolve(artifactsRoot ?? process.env.CRONFORGE_ARTIFACTS_DIR ?? './data/artifacts');
    this.sinks = [new NatsJetStreamEventSink(jetstream), new KafkaRestEventSink()];
  }

  public attachJobTrigger(fn: JobRuleTriggerFn): void {
    this.triggerJobCallback = fn;
  }

  public registerSink(sink: EventSink): void {
    this.sinks.push(sink);
  }

  public getEventSinksStatus(): EventSinkStatus[] {
    const activeRulesCount = (
      this.store.db.prepare('SELECT COUNT(*) as c FROM state_transition_rules WHERE enabled = 1').get() as { c: number }
    ).c;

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
      ...this.sinks.map((s) => s.getStatus()),
    ];
  }

  private getDefaultTtlSeconds(): number {
    const parsed = Number(process.env.RESULT_DEFAULT_TTL_SEC || 7 * 24 * 3600);
    return Number.isFinite(parsed) && parsed >= 60 ? Math.round(parsed) : 7 * 24 * 3600;
  }

  public findIdempotentRunId(jobId: string, idempotencyKey: string): string | null {
    const row = this.store.db
      .prepare('SELECT run_id FROM run_results WHERE job_id = ? AND idempotency_key = ? LIMIT 1')
      .get(jobId, idempotencyKey) as { run_id: string } | undefined;
    return row ? String(row.run_id) : null;
  }

  public registerPendingResult(params: {
    runId: string;
    jobId: string;
    correlationId?: string | null;
    idempotencyKey?: string | null;
    dataSchema?: string | null;
    ttlSeconds?: number;
    includeOutputInCallback?: boolean;
  }): void {
    const now = new Date();
    const nowIso = now.toISOString();
    const ttl = Math.min(30 * 24 * 3600, Math.max(60, params.ttlSeconds ?? this.getDefaultTtlSeconds()));
    const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();

    this.store.db
      .prepare(
        `INSERT OR IGNORE INTO run_results (
          run_id, job_id, correlation_id, idempotency_key, schema_version, data_schema,
          result_state, include_output_in_callback, fetched_count, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'cronforge.result.v1', ?, 'PENDING', ?, 0, ?, ?, ?)`
      )
      .run(
        params.runId,
        params.jobId,
        params.correlationId ?? null,
        params.idempotencyKey ?? null,
        params.dataSchema ?? null,
        params.includeOutputInCallback ? 1 : 0,
        expiresAt,
        nowIso,
        nowIso
      );
  }

  private extractStructuredOutput(
    run: RunRecord,
    logs: Array<{ ts: string; stream: string; line: string }>,
    redactList: string[]
  ): Record<string, unknown> {
    const data: Record<string, unknown> = {};

    // 1. Pull typed XCom entries produced by this run
    const entries = this.xcom.listByRun(run.id);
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
          // ignore non-JSON stdout line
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

    // Ensure a row exists even for runs triggered outside /dispatch (e.g. cron / manual / DAG)
    this.registerPendingResult({
      runId: run.id,
      jobId: job.id,
      correlationId: run.correlationId,
    });

    const rawLogs = this.store.db
      .prepare('SELECT ts, stream, line FROM job_run_logs WHERE run_id = ? ORDER BY id DESC LIMIT 40')
      .all(run.id) as Array<{ ts: string; stream: string; line: string }>;
    const logsTail = rawLogs.reverse().map((l) => ({
      ts: String(l.ts),
      stream: String(l.stream),
      line: String(redactRecursive(l.line, redactList)),
    }));

    const structuredData = this.extractStructuredOutput(run, logsTail, redactList);
    const resultState: ResultDeliveryState = status === 'SUCCESS' ? 'READY' : 'FAILED';
    const summary =
      status === 'SUCCESS'
        ? `Job "${job.name}" completed successfully in ${durationMs}ms (exitCode=${exitCode ?? 0})`
        : `Job "${job.name}" ended with ${status}: ${errorMessage ?? `exitCode=${exitCode ?? 'unknown'}`}`;

    const artifacts = this.listArtifactDescriptors(run.id, false);
    const outputBlock = {
      summary,
      data: structuredData,
      artifacts,
      logsTail,
    };
    const outputSha256 = sha256Hex(JSON.stringify(outputBlock));
    const nowIso = new Date().toISOString();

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
    this.store.db.exec('BEGIN IMMEDIATE');
    try {
      this.store.db
        .prepare(
          `UPDATE run_results
           SET result_state = ?, summary = ?, output_json = ?, output_sha256 = ?, updated_at = ?
           WHERE run_id = ?`
        )
        .run(resultState, summary, JSON.stringify(structuredData), outputSha256, nowIso, run.id);

      this.store.db
        .prepare(
          `INSERT INTO state_outbox_events (
            id, event_type, schema_version, run_id, job_id, correlation_id,
            from_state, to_state, payload_json, status, attempts, dispatched_sinks_json, created_at
          ) VALUES (?, ?, 'cronforge.event.v1', ?, ?, ?, 'PENDING', ?, ?, 'PENDING', 0, '[]', ?)`
        )
        .run(
          outboxId,
          runEventType,
          run.id,
          job.id,
          run.correlationId ?? null,
          resultState,
          JSON.stringify(eventPayload),
          nowIso
        );

      this.store.db.exec('COMMIT');
    } catch (err) {
      try {
        this.store.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    // Dispatch outbox asynchronously (non-blocking for executor completion, awaited inside tests via flush)
    void this.dispatchOutboxEventById(outboxId, run.envOverrides).catch(() => {});

    const metaRow = this.store.db
      .prepare('SELECT include_output_in_callback FROM run_results WHERE run_id = ?')
      .get(run.id) as { include_output_in_callback: number } | undefined;

    const envelope = this.buildResultEnvelope(run, { includePresigned: false, incrementFetch: false });
    return {
      envelope: envelope!,
      includeOutputInCallback: Boolean(metaRow?.include_output_in_callback),
    };
  }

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
    const maxBytes = 10 * 1024 * 1024;
    if (params.content.length > maxBytes) {
      throw new Error(`Artifact exceeds maximum allowed size (${maxBytes} bytes)`);
    }

    const artifactId = `art_${crypto.randomBytes(8).toString('hex')}`;
    const sha256 = sha256Hex(params.content);
    const now = new Date();
    const nowIso = now.toISOString();
    const ttl = Math.min(30 * 24 * 3600, Math.max(60, params.ttlSeconds ?? this.getDefaultTtlSeconds()));
    const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();

    let storageBackend: 'garage_s3' | 'local' = 'local';
    let objectKey: string;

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
      const safeRun = params.run.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeFile = params.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const relKey = path.join(safeRun, `${artifactId}_${safeFile}`);
      const fullPath = path.resolve(this.localArtifactsRoot, relKey);
      if (!fullPath.startsWith(`${this.localArtifactsRoot}${path.sep}`)) {
        throw new Error('Blocked artifact path traversal attempt');
      }
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, params.content);
      storageBackend = 'local';
      objectKey = relKey.replace(/\\/g, '/');
    }

    this.store.db
      .prepare(
        `INSERT INTO run_artifacts (
          id, run_id, job_id, name, mime_type, size_bytes, sha256,
          storage_backend, object_key, download_count, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        artifactId,
        params.run.id,
        params.run.jobId,
        params.name,
        params.mimeType,
        params.content.length,
        sha256,
        storageBackend,
        objectKey,
        expiresAt,
        nowIso
      );

    this.store.appendAudit({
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

    return this.listArtifactDescriptors(params.run.id, true).find((a) => a.artifactId === artifactId)!;
  }

  public listArtifactDescriptors(runId: string, includePresigned: boolean): ClaimCheckArtifactDescriptor[] {
    const rows = this.store.db
      .prepare('SELECT * FROM run_artifacts WHERE run_id = ? ORDER BY created_at DESC')
      .all(runId) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const storage = String(r.storage_backend) === 'garage_s3' ? 'garage_s3' : 'local';
      const objectKey = String(r.object_key);
      const name = String(r.name);
      const presigned =
        includePresigned && storage === 'garage_s3'
          ? this.garage.createPresignedArtifactUrl(objectKey, undefined, name)
          : null;

      return {
        artifactId: String(r.id),
        name,
        mimeType: String(r.mime_type),
        sizeBytes: Number(r.size_bytes),
        sha256: String(r.sha256),
        storage,
        objectKey,
        downloadUrl: `/api/v1/runs/${runId}/artifacts/${String(r.id)}/download`,
        presignedUrl: presigned?.url ?? null,
        presignedExpiresAt: presigned?.expiresAt ?? null,
        downloadCount: Number(r.download_count ?? 0),
        expiresAt: String(r.expires_at),
        createdAt: String(r.created_at),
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
    const row = this.store.db
      .prepare('SELECT * FROM run_artifacts WHERE id = ? AND run_id = ?')
      .get(params.artifactId, params.runId) as Record<string, unknown> | undefined;

    if (!row) {
      return { ok: false, status: 404, code: 'ARTIFACT_NOT_FOUND', message: 'Artifact not found for this run' };
    }

    const expiresAt = String(row.expires_at);
    if (Date.now() > new Date(expiresAt).getTime()) {
      return { ok: false, status: 410, code: 'ARTIFACT_EXPIRED', message: 'Artifact TTL has expired' };
    }

    const storage = String(row.storage_backend) === 'garage_s3' ? 'garage_s3' : 'local';
    const objectKey = String(row.object_key);
    const name = String(row.name);
    const expectedSha256 = String(row.sha256);

    const nowIso = new Date().toISOString();
    this.store.db
      .prepare('UPDATE run_artifacts SET download_count = download_count + 1, last_downloaded_at = ? WHERE id = ?')
      .run(nowIso, params.artifactId);

    this.store.appendAudit({
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      action: 'ARTIFACT_DOWNLOADED',
      resourceType: 'run_artifact',
      resourceId: params.artifactId,
      details: {
        runId: params.runId,
        name,
        storage,
        mode: params.mode,
      },
      ipAddress: params.ipAddress,
    });

    const descriptor = this.listArtifactDescriptors(params.runId, storage === 'garage_s3').find(
      (a) => a.artifactId === params.artifactId
    )!;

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
      content = await this.garage.getArtifactObject(objectKey);
    } else {
      const fullPath = path.resolve(this.localArtifactsRoot, objectKey);
      if (!fullPath.startsWith(`${this.localArtifactsRoot}${path.sep}`) || !fs.existsSync(fullPath)) {
        return { ok: false, status: 404, code: 'ARTIFACT_BLOB_MISSING', message: 'Artifact payload no longer present' };
      }
      content = fs.readFileSync(fullPath);
    }

    const actualSha = sha256Hex(content);
    if (actualSha !== expectedSha256) {
      return {
        ok: false,
        status: 500,
        code: 'ARTIFACT_INTEGRITY_MISMATCH',
        message: 'Artifact SHA-256 integrity verification failed',
      };
    }

    return { ok: true, mode: 'stream', descriptor, content };
  }

  public buildResultEnvelope(
    run: RunRecord,
    options: { includePresigned?: boolean; incrementFetch?: boolean } = {}
  ): VersionedResultEnvelopeV1 | null {
    let row = this.store.db.prepare('SELECT * FROM run_results WHERE run_id = ?').get(run.id) as
      | Record<string, unknown>
      | undefined;

    if (!row) {
      this.registerPendingResult({ runId: run.id, jobId: run.jobId, correlationId: run.correlationId });
      row = this.store.db.prepare('SELECT * FROM run_results WHERE run_id = ?').get(run.id) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
    }

    const nowIso = new Date().toISOString();
    let state = String(row.result_state) as ResultDeliveryState;
    const expiresAt = String(row.expires_at);
    const terminal = run.status !== 'QUEUED' && run.status !== 'RUNNING';

    // Handle TTL expiry transition
    if (state !== 'EXPIRED' && Date.now() > new Date(expiresAt).getTime()) {
      const prev = state;
      state = 'EXPIRED';
      this.store.db
        .prepare('UPDATE run_results SET result_state = ?, updated_at = ? WHERE run_id = ?')
        .run('EXPIRED', nowIso, run.id);
      this.enqueueOutboxEvent({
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

    let fetchedCount = Number(row.fetched_count ?? 0);
    let firstFetchedAt = row.first_fetched_at ? String(row.first_fetched_at) : null;
    let lastFetchedAt = row.last_fetched_at ? String(row.last_fetched_at) : null;

    if (options.incrementFetch && state !== 'PENDING') {
      fetchedCount += 1;
      firstFetchedAt = firstFetchedAt ?? nowIso;
      lastFetchedAt = nowIso;
      this.store.db
        .prepare(
          'UPDATE run_results SET fetched_count = ?, first_fetched_at = COALESCE(first_fetched_at, ?), last_fetched_at = ?, updated_at = ? WHERE run_id = ?'
        )
        .run(fetchedCount, nowIso, nowIso, nowIso, run.id);
    }

    const logsRows = this.store.db
      .prepare('SELECT ts, stream, line FROM job_run_logs WHERE run_id = ? ORDER BY id DESC LIMIT 40')
      .all(run.id) as Array<{ ts: string; stream: string; line: string }>;
    const logsTail = logsRows.reverse().map((l) => ({
      ts: String(l.ts),
      stream: String(l.stream),
      line: String(l.line),
    }));

    const parsedData = row.output_json ? (JSON.parse(String(row.output_json)) as Record<string, unknown>) : {};
    const artifacts = this.listArtifactDescriptors(run.id, Boolean(options.includePresigned));
    const summary = row.summary ? String(row.summary) : null;

    const outputBlock = {
      summary,
      data: parsedData,
      artifacts,
      logsTail,
    };
    const integritySha = row.output_sha256 ? String(row.output_sha256) : sha256Hex(JSON.stringify(outputBlock));

    return {
      schemaVersion: 'cronforge.result.v1',
      dataSchema: row.data_schema ? String(row.data_schema) : null,
      delivery: {
        state,
        fetchedCount,
        firstFetchedAt,
        lastFetchedAt,
        acknowledgedAt: row.acknowledged_at ? String(row.acknowledged_at) : null,
        acknowledgedBy: row.acknowledged_by ? String(row.acknowledged_by) : null,
        ackNote: row.ack_note ? String(row.ack_note) : null,
        expiresAt,
      },
      execution: {
        runId: run.id,
        jobId: run.jobId,
        jobName: run.jobName ?? null,
        jobVersion: run.version,
        correlationId: run.correlationId ?? (row.correlation_id ? String(row.correlation_id) : null),
        idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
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
  }): Promise<{ ok: true; envelope: VersionedResultEnvelopeV1; alreadyConsumed: boolean } | { ok: false; status: number; code: string; message: string }> {
    const existing = this.buildResultEnvelope(params.run, { includePresigned: false, incrementFetch: false });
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

    const nowIso = new Date().toISOString();
    const outboxId = `evt_${crypto.randomBytes(8).toString('hex')}`;
    const prevState = existing.delivery.state;

    const jobRow = this.store.db.prepare('SELECT tags_json, name FROM jobs WHERE id = ?').get(params.run.jobId) as
      | { tags_json: string; name: string }
      | undefined;

    const eventPayload: Record<string, unknown> = {
      schemaVersion: 'cronforge.result.v1',
      runId: params.run.id,
      jobId: params.run.jobId,
      jobName: jobRow?.name ?? params.run.jobName ?? null,
      jobTags: jobRow ? (JSON.parse(jobRow.tags_json) as string[]) : [],
      correlationId: existing.execution.correlationId,
      acknowledgedBy: params.actorEmail,
      acknowledgedAt: nowIso,
      ackNote: params.note ?? null,
      data: existing.output.data,
      outputSha256: existing.integrity.sha256,
    };

    // Atomic state transition READY -> CONSUMED + Outbox event write
    this.store.db.exec('BEGIN IMMEDIATE');
    try {
      this.store.db
        .prepare(
          `UPDATE run_results
           SET result_state = 'CONSUMED', acknowledged_at = ?, acknowledged_by = ?, ack_note = ?, updated_at = ?
           WHERE run_id = ?`
        )
        .run(nowIso, params.actorEmail, params.note ?? null, nowIso, params.run.id);

      this.store.db
        .prepare(
          `INSERT INTO state_outbox_events (
            id, event_type, schema_version, run_id, job_id, correlation_id,
            from_state, to_state, payload_json, status, attempts, dispatched_sinks_json, created_at
          ) VALUES (?, 'result.consumed', 'cronforge.event.v1', ?, ?, ?, ?, 'CONSUMED', ?, 'PENDING', 0, '[]', ?)`
        )
        .run(
          outboxId,
          params.run.id,
          params.run.jobId,
          existing.execution.correlationId,
          prevState,
          JSON.stringify(eventPayload),
          nowIso
        );

      this.store.db.exec('COMMIT');
    } catch (err) {
      try {
        this.store.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    this.store.appendAudit({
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

    const updated = this.buildResultEnvelope(params.run, { includePresigned: false, incrementFetch: false })!;
    return { ok: true, envelope: updated, alreadyConsumed: false };
  }

  public findLatestRunIdByCorrelation(correlationId: string): string | null {
    const row = this.store.db
      .prepare('SELECT run_id FROM run_results WHERE correlation_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(correlationId) as { run_id: string } | undefined;
    if (row) return String(row.run_id);

    const runRow = this.store.db
      .prepare('SELECT id FROM job_runs WHERE correlation_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(correlationId) as { id: string } | undefined;
    return runRow ? String(runRow.id) : null;
  }

  private enqueueOutboxEvent(params: {
    eventType: StateEventType;
    runId?: string | null;
    jobId?: string | null;
    correlationId?: string | null;
    fromState?: string | null;
    toState: string;
    payload: Record<string, unknown>;
  }): string {
    const id = `evt_${crypto.randomBytes(8).toString('hex')}`;
    const nowIso = new Date().toISOString();
    this.store.db
      .prepare(
        `INSERT INTO state_outbox_events (
          id, event_type, schema_version, run_id, job_id, correlation_id,
          from_state, to_state, payload_json, status, attempts, dispatched_sinks_json, created_at
        ) VALUES (?, ?, 'cronforge.event.v1', ?, ?, ?, ?, ?, ?, 'PENDING', 0, '[]', ?)`
      )
      .run(
        id,
        params.eventType,
        params.runId ?? null,
        params.jobId ?? null,
        params.correlationId ?? null,
        params.fromState ?? null,
        params.toState,
        JSON.stringify(params.payload),
        nowIso
      );
    void this.dispatchOutboxEventById(id).catch(() => {});
    return id;
  }

  public async dispatchOutboxEventById(
    eventId: string,
    originEnvOverrides: Record<string, string> = {}
  ): Promise<void> {
    const row = this.store.db.prepare('SELECT * FROM state_outbox_events WHERE id = ?').get(eventId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return;

    const event = this.mapOutboxRow(row);
    const dispatchedSinks: string[] = [];
    const errors: string[] = [];

    // 1. Evaluate internal Event-Driven State-Transition Actions
    const rules = this.listRules().filter((r) => r.enabled && (r.eventType === '*' || r.eventType === event.eventType));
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
          this.store.appendAudit({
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

    const nowIso = new Date().toISOString();
    const finalStatus = errors.length > 0 && dispatchedSinks.length === 0 ? 'FAILED' : 'DISPATCHED';
    this.store.db
      .prepare(
        `UPDATE state_outbox_events
         SET status = ?, attempts = attempts + 1, dispatched_sinks_json = ?, last_error = ?, dispatched_at = ?
         WHERE id = ?`
      )
      .run(
        finalStatus,
        JSON.stringify(dispatchedSinks),
        errors.length > 0 ? errors.join('; ').slice(0, 1000) : null,
        nowIso,
        event.id
      );
  }

  public listOutboxEvents(limit = 50, eventType?: string): OutboxEventRecord[] {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = eventType
      ? (this.store.db
          .prepare('SELECT * FROM state_outbox_events WHERE event_type = ? ORDER BY created_at DESC LIMIT ?')
          .all(eventType, safeLimit) as Array<Record<string, unknown>>)
      : (this.store.db
          .prepare('SELECT * FROM state_outbox_events ORDER BY created_at DESC LIMIT ?')
          .all(safeLimit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapOutboxRow(r));
  }

  public listRules(): StateTransitionRuleRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM state_transition_rules ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRuleRow(r));
  }

  public createRule(input: {
    name: string;
    enabled: boolean;
    eventType: StateEventType | '*';
    jobIdFilter?: string | null;
    tagFilter?: string | null;
    condition?: StateRuleCondition | null;
    actionType: 'TRIGGER_JOB' | 'WEBHOOK_PUSH' | 'AUDIT_NOTE';
    actionConfig: Record<string, unknown>;
  }): StateTransitionRuleRecord {
    const id = `rule_${crypto.randomBytes(6).toString('hex')}`;
    const nowIso = new Date().toISOString();
    this.store.db
      .prepare(
        `INSERT INTO state_transition_rules (
          id, name, enabled, event_type, job_id_filter, tag_filter,
          condition_json, action_type, action_config_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.enabled ? 1 : 0,
        input.eventType,
        input.jobIdFilter ?? null,
        input.tagFilter ?? null,
        input.condition ? JSON.stringify(input.condition) : null,
        input.actionType,
        JSON.stringify(input.actionConfig),
        nowIso,
        nowIso
      );
    const created = this.store.db.prepare('SELECT * FROM state_transition_rules WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return this.mapRuleRow(created);
  }

  public deleteRule(ruleId: string): boolean {
    const info = this.store.db.prepare('DELETE FROM state_transition_rules WHERE id = ?').run(ruleId);
    return Number(info.changes) > 0;
  }

  private mapOutboxRow(row: Record<string, unknown>): OutboxEventRecord {
    return {
      id: String(row.id),
      eventType: String(row.event_type) as StateEventType,
      schemaVersion: 'cronforge.event.v1',
      runId: row.run_id ? String(row.run_id) : null,
      jobId: row.job_id ? String(row.job_id) : null,
      correlationId: row.correlation_id ? String(row.correlation_id) : null,
      fromState: row.from_state ? String(row.from_state) : null,
      toState: String(row.to_state),
      payload: JSON.parse(String(row.payload_json ?? '{}')) as Record<string, unknown>,
      status: String(row.status) as OutboxEventRecord['status'],
      attempts: Number(row.attempts ?? 0),
      dispatchedSinks: JSON.parse(String(row.dispatched_sinks_json ?? '[]')) as string[],
      lastError: row.last_error ? String(row.last_error) : null,
      dispatchedAt: row.dispatched_at ? String(row.dispatched_at) : null,
      createdAt: String(row.created_at),
    };
  }

  private mapRuleRow(row: Record<string, unknown>): StateTransitionRuleRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      enabled: Boolean(row.enabled),
      eventType: String(row.event_type) as StateTransitionRuleRecord['eventType'],
      jobIdFilter: row.job_id_filter ? String(row.job_id_filter) : null,
      tagFilter: row.tag_filter ? String(row.tag_filter) : null,
      condition: row.condition_json ? (JSON.parse(String(row.condition_json)) as StateRuleCondition) : null,
      actionType: String(row.action_type) as StateTransitionRuleRecord['actionType'],
      actionConfig: JSON.parse(String(row.action_config_json ?? '{}')) as Record<string, unknown>,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}
