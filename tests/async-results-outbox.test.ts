import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { signAwsV4PresignedGetUrl } from '../server/garageStorage.js';
import { createPlatform, type PlatformContext } from '../server/platform.js';

let platform: PlatformContext;
let server: http.Server;
let baseUrl = '';
let tmpDir = '';
let adminToken = '';

async function api<T = unknown>(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; headers: Headers; body: { success: boolean; data: T; error: { code: string; message: string } | null } }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const body = (await res.json()) as { success: boolean; data: T; error: { code: string; message: string } | null };
  return { status: res.status, headers: res.headers, body };
}

async function waitForRunTerminal(runId: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await api<{ status: string; exitCode: number | null }>(`/api/v1/runs/${runId}/status`, {
      token: adminToken,
    });
    if (r.status === 200 && r.body.data.status !== 'RUNNING' && r.body.data.status !== 'QUEUED') {
      return r.body.data;
    }
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error(`Run ${runId} did not finish within ${timeoutMs}ms`);
}

describe('CronForge Async Result Delivery (cronforge.result.v1), Claim-Check Artifacts & Event Bus', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-async-results-test-'));
    const dbPath = path.join(tmpDir, 'cronforge-async.db');
    platform = createPlatform({
      dbPath,
      masterKey: crypto.randomBytes(32).toString('hex'),
      startScheduler: false,
    });

    await new Promise<void>((resolve) => {
      server = platform.app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    const login = await api<{ sessionToken: string }>('/api/v1/auth/demo-login', {
      method: 'POST',
      body: { role: 'platform_admin' },
    });
    assert.equal(login.status, 200);
    adminToken = login.body.data.sessionToken;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    platform.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Idempotent dispatch, versioned cronforge.result.v1 Pull, secret redaction & correlationId lookup', async () => {
    // Store a Vault secret to verify automatic redaction in extracted result output
    const secretVal = 'TOP_SECRET_ERP_TOKEN_99421';
    const secRes = await api('/api/v1/secrets', {
      method: 'POST',
      token: adminToken,
      body: { keyName: 'ERP_EXPORT_TOKEN', value: secretVal, description: 'ERP test token' },
    });
    assert.equal(secRes.status, 201);

    // Create a Node job that prints structured JSON including a secret value
    const createJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'ERP Invoice Export Async Job',
        description: 'Emits JSON output for cronforge.result.v1 pull verification',
        runtime: 'node',
        cronExpression: '0 2 * * *',
        timezone: 'Europe/Rome',
        status: 'ACTIVE',
        timeoutSeconds: 30,
        maxRetries: 0,
        retryBackoffSec: 5,
        concurrencyPolicy: 'ALLOW',
        isolationMode: 'local',
        scriptBody:
          'console.log(JSON.stringify({ recordsExported: 128, tokenEcho: process.env.ERP_EXPORT_TOKEN, status: "ok" }));',
        tags: ['erp', 'async-test'],
        secretKeys: ['ERP_EXPORT_TOKEN'],
      },
    });
    assert.equal(createJob.status, 201);
    const jobId = createJob.body.data.id;

    // First async dispatch with Idempotency-Key header
    const correlationId = 'erp-inv-batch-2026-001';
    const idempotencyKey = 'idem-erp-inv-2026-001';
    const dispatch1 = await api<{
      runId: string;
      schemaVersion: string;
      idempotentReplay: boolean;
      resultUrl: string;
      ackUrl: string;
    }>(`/api/v1/jobs/${jobId}/dispatch`, {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: {
        correlationId,
        dataSchema: 'erp.invoice.export.v1',
        resultTtlSeconds: 3600,
      },
    });
    assert.equal(dispatch1.status, 202);
    assert.equal(dispatch1.body.data.schemaVersion, 'cronforge.result.v1');
    assert.equal(dispatch1.body.data.idempotentReplay, false);
    assert.ok(dispatch1.body.data.resultUrl.endsWith(`/runs/${dispatch1.body.data.runId}/result`));
    assert.ok(dispatch1.body.data.ackUrl.endsWith(`/runs/${dispatch1.body.data.runId}/result/ack`));

    // Second dispatch with the same Idempotency-Key must replay existing runId with HTTP 200
    const dispatch2 = await api<{ runId: string; idempotentReplay: boolean }>(`/api/v1/jobs/${jobId}/dispatch`, {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: { correlationId, dataSchema: 'erp.invoice.export.v1' },
    });
    assert.equal(dispatch2.status, 200);
    assert.equal(dispatch2.headers.get('x-idempotent-replay'), 'true');
    assert.equal(dispatch2.body.data.idempotentReplay, true);
    assert.equal(dispatch2.body.data.runId, dispatch1.body.data.runId);

    // Wait for execution completion
    const terminal = await waitForRunTerminal(dispatch1.body.data.runId);
    assert.equal(terminal.status, 'SUCCESS');

    // Protected Pull of versioned cronforge.result.v1 envelope
    const pull = await api<{
      schemaVersion: string;
      dataSchema: string | null;
      delivery: { state: string; fetchedCount: number };
      execution: { runId: string; correlationId: string | null; status: string };
      output: { summary: string | null; data: { recordsExported: number; tokenEcho: string; status: string } };
      integrity: { sha256: string };
    }>(`/api/v1/runs/${dispatch1.body.data.runId}/result`, { token: adminToken });

    assert.equal(pull.status, 200);
    assert.equal(pull.body.data.schemaVersion, 'cronforge.result.v1');
    assert.equal(pull.body.data.dataSchema, 'erp.invoice.export.v1');
    assert.equal(pull.body.data.delivery.state, 'READY');
    assert.equal(pull.body.data.execution.runId, dispatch1.body.data.runId);
    assert.equal(pull.body.data.execution.correlationId, correlationId);
    assert.equal(pull.body.data.output.data.recordsExported, 128);
    assert.equal(pull.body.data.output.data.status, 'ok');
    // Secret must be redacted and never leak in result envelope
    assert.ok(!JSON.stringify(pull.body.data).includes(secretVal));
    assert.equal(pull.body.data.integrity.sha256.length, 64);

    // Lookup by external business correlationId
    const byCorr = await api<{ execution: { runId: string }; delivery: { state: string } }>(
      `/api/v1/async/results/by-correlation/${encodeURIComponent(correlationId)}`,
      { token: adminToken }
    );
    assert.equal(byCorr.status, 200);
    assert.equal(byCorr.body.data.execution.runId, dispatch1.body.data.runId);
    assert.equal(byCorr.body.data.delivery.state, 'READY');
  });

  it('2. Claim-Check Artifact upload, audited SHA-256 download & Garage S3 SigV4 Pre-Signed URL generation', async () => {
    const createJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Artifact Producer Job',
        runtime: 'node',
        cronExpression: '0 3 * * *',
        timezone: 'UTC',
        status: 'ACTIVE',
        timeoutSeconds: 20,
        maxRetries: 0,
        retryBackoffSec: 5,
        concurrencyPolicy: 'ALLOW',
        isolationMode: 'local',
        scriptBody: 'console.log("ok");',
        tags: ['artifacts'],
      },
    });
    assert.equal(createJob.status, 201);

    const dispatch = await api<{ runId: string }>(`/api/v1/jobs/${createJob.body.data.id}/dispatch`, {
      method: 'POST',
      token: adminToken,
      body: { correlationId: 'art-corr-01' },
    });
    assert.equal(dispatch.status, 202);
    const runId = dispatch.body.data.runId;
    await waitForRunTerminal(runId);

    const csvPayload = 'invoice_id,amount_eur,status\nINV-001,1450.00,PAID\nINV-002,890.50,OPEN\n';
    const expectedSha256 = crypto.createHash('sha256').update(csvPayload, 'utf8').digest('hex');

    const upload = await api<{
      artifactId: string;
      name: string;
      sha256: string;
      sizeBytes: number;
      storage: string;
      downloadUrl: string;
    }>(`/api/v1/runs/${runId}/artifacts`, {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'invoices-report.csv',
        mimeType: 'text/csv',
        contentBase64: Buffer.from(csvPayload, 'utf8').toString('base64'),
        ttlSeconds: 3600,
      },
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.body.data.sha256, expectedSha256);
    assert.equal(upload.body.data.sizeBytes, Buffer.byteLength(csvPayload, 'utf8'));

    // Controlled download stream with SHA-256 verification header
    const dlRes = await fetch(`${baseUrl}${upload.body.data.downloadUrl}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-artifact-sha256'), expectedSha256);
    assert.equal(dlRes.headers.get('cache-control'), 'private, no-store');
    const downloadedText = await dlRes.text();
    assert.equal(downloadedText, csvPayload);

    // Verify AWS SigV4 Pre-Signed GET URL minting for Deuxfleurs Garage S3 without exposing secret key
    const secretKey = 'garage_super_secret_access_key_do_not_leak';
    const presigned = signAwsV4PresignedGetUrl({
      endpoint: 'https://garage.internal.example:3900',
      bucket: 'cronforge-artifacts',
      objectKey: `artifacts/${runId}/invoices-report.csv`,
      region: 'garage',
      accessKeyId: 'GK1234567890ABCDEF',
      secretAccessKey: secretKey,
      forcePathStyle: true,
      expiresInSeconds: 300,
      downloadFileName: 'invoices-report.csv',
    });
    assert.ok(presigned.url.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.ok(presigned.url.includes('X-Amz-Expires=300'));
    assert.ok(presigned.url.includes('X-Amz-Signature='));
    assert.ok(!presigned.url.includes(secretKey));
    assert.equal(presigned.expiresInSeconds, 300);
  });

  it('3. Result ACK (READY -> CONSUMED), Transactional Outbox, State-Transition Rule TRIGGER_JOB & Pluggable EventSinks', async () => {
    // Create downstream cleanup job
    const cleanupJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Post-ACK Staging Cleanup Job',
        runtime: 'node',
        cronExpression: '0 4 * * *',
        timezone: 'UTC',
        status: 'ACTIVE',
        timeoutSeconds: 20,
        maxRetries: 0,
        retryBackoffSec: 5,
        concurrencyPolicy: 'ALLOW',
        isolationMode: 'local',
        scriptBody: 'console.log(JSON.stringify({ cleaned: true, sourceRun: process.env.CRONFORGE_EVENT_RUN_ID || null }));',
        tags: ['cleanup'],
      },
    });
    assert.equal(cleanupJob.status, 201);
    const cleanupJobId = cleanupJob.body.data.id;

    // Create source producer job
    const producerJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Order Sync Producer',
        runtime: 'node',
        cronExpression: '0 5 * * *',
        timezone: 'UTC',
        status: 'ACTIVE',
        timeoutSeconds: 20,
        maxRetries: 0,
        retryBackoffSec: 5,
        concurrencyPolicy: 'ALLOW',
        isolationMode: 'local',
        scriptBody: 'console.log(JSON.stringify({ syncedOrders: 17 }));',
        tags: ['orders-chain'],
      },
    });
    assert.equal(producerJob.status, 201);
    const producerJobId = producerJob.body.data.id;

    // Register a State-Transition Rule: whenever result.consumed fires for producerJobId -> TRIGGER_JOB cleanupJobId
    const ruleRes = await api<{ id: string }>('/api/v1/events/rules', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Trigger cleanup after consumer ACK',
        enabled: true,
        eventType: 'result.consumed',
        jobIdFilter: producerJobId,
        actionType: 'TRIGGER_JOB',
        actionConfig: { targetJobId: cleanupJobId, passTriggerEnv: true },
      },
    });
    assert.equal(ruleRes.status, 201);

    // Dispatch producer and wait for completion
    const dispatch = await api<{ runId: string }>(`/api/v1/jobs/${producerJobId}/dispatch`, {
      method: 'POST',
      token: adminToken,
      body: { correlationId: 'orders-chain-01' },
    });
    assert.equal(dispatch.status, 202);
    const producerRunId = dispatch.body.data.runId;
    await waitForRunTerminal(producerRunId);

    // Acknowledge consumption (READY -> CONSUMED)
    const ack1 = await api<{ alreadyConsumed: boolean; result: { delivery: { state: string; acknowledgedAt: string | null } } }>(
      `/api/v1/runs/${producerRunId}/result/ack`,
      {
        method: 'POST',
        token: adminToken,
        body: { note: 'Ingested by downstream ERP' },
      }
    );
    assert.equal(ack1.status, 200);
    assert.equal(ack1.body.data.alreadyConsumed, false);
    assert.equal(ack1.body.data.result.delivery.state, 'CONSUMED');
    assert.ok(ack1.body.data.result.delivery.acknowledgedAt);

    // Repeated ACK is safely idempotent
    const ack2 = await api<{ alreadyConsumed: boolean }>(`/api/v1/runs/${producerRunId}/result/ack`, {
      method: 'POST',
      token: adminToken,
      body: { note: 'Duplicate retry' },
    });
    assert.equal(ack2.status, 200);
    assert.equal(ack2.body.data.alreadyConsumed, true);

    // Wait briefly and confirm the State-Transition Rule automatically triggered the cleanup job!
    let cleanupRuns: Array<{ id: string; status: string }> = [];
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const runsRes = await api<Array<{ id: string; status: string }>>(`/api/v1/runs?jobId=${cleanupJobId}`, {
        token: adminToken,
      });
      if (runsRes.status === 200 && runsRes.body.data.length > 0 && runsRes.body.data[0].status === 'SUCCESS') {
        cleanupRuns = runsRes.body.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(cleanupRuns.length >= 1, 'Expected State-Transition Rule to trigger cleanup job after result.consumed ACK');
    assert.equal(cleanupRuns[0].status, 'SUCCESS');

    // Inspect Transactional Outbox & Pluggable EventSinks (NATS native + Kafka zero-hard-dependency adapter)
    const outboxRes = await api<{
      sinks: Array<{ name: string; kind: string; details: Record<string, unknown> }>;
      events: Array<{ eventType: string; runId: string | null }>;
    }>('/api/v1/events/outbox?limit=50', { token: adminToken });

    assert.equal(outboxRes.status, 200);
    const natsSink = outboxRes.body.data.sinks.find((s) => s.name === 'nats-jetstream');
    const kafkaSink = outboxRes.body.data.sinks.find((s) => s.name === 'kafka-adapter');
    assert.ok(natsSink, 'Expected nats-jetstream sink in /api/v1/events/outbox');
    assert.ok(kafkaSink, 'Expected kafka-adapter sink in /api/v1/events/outbox');
    assert.equal(kafkaSink.details.hardDependency, false);

    const hasResultReady = outboxRes.body.data.events.some(
      (e) => e.eventType === 'result.ready' && e.runId === producerRunId
    );
    const hasResultConsumed = outboxRes.body.data.events.some(
      (e) => e.eventType === 'result.consumed' && e.runId === producerRunId
    );
    assert.ok(hasResultReady, 'Expected result.ready event in Transactional Outbox');
    assert.ok(hasResultConsumed, 'Expected result.consumed event in Transactional Outbox');
  });
});
