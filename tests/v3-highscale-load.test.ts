import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createPlatform, type PlatformContext } from '../server/platform.js';

let platform: PlatformContext;
let server: http.Server;
let baseUrl = '';
let tmpDir = '';
let adminToken = '';

interface ApiResp<T> {
  status: number;
  headers: Headers;
  body: {
    success: boolean;
    data: T;
    meta?: { page?: number; pageSize?: number; total?: number; totalPages?: number };
    error: { code: string; message: string } | null;
  };
}

async function api<T = unknown>(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<ApiResp<T>> {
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
  const body = (await res.json()) as ApiResp<T>['body'];
  return { status: res.status, headers: res.headers, body };
}

async function waitForRunTerminal(runId: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await api<{ status: string; exitCode: number | null; durationMs: number | null }>(
      `/api/v1/runs/${runId}/status`,
      { token: adminToken }
    );
    if (r.status === 200 && r.body.data.status !== 'RUNNING' && r.body.data.status !== 'QUEUED') {
      return r.body.data;
    }
    await new Promise((res) => setTimeout(res, 40));
  }
  throw new Error(`Run ${runId} did not finish within ${timeoutMs}ms`);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

describe('CronForge v3 High-Scale Enterprise Load, Garage S3, Merkle & Pagination Suite', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-v3-load-'));
    platform = await createPlatform({
      memory: true,
      masterKey: crypto.randomBytes(32).toString('hex'),
      startScheduler: false,
      role: 'all',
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
    await platform.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Sustained High-Volume Dispatch Benchmark (target >= 500–1,000+ jobs/min) & RunLogBatcher IOPS Compression', async () => {
    const createJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'High-Scale Load Benchmark Job',
        description: 'Lightweight bash run for sustained throughput benchmarking',
        runtime: 'bash',
        cronExpression: '0 0 * * *',
        timezone: 'UTC',
        concurrencyPolicy: 'ALLOW',
        timeoutSeconds: 15,
        maxRetries: 0,
        scriptBody: 'echo "BENCH_OK_$WAVE_SEQ"',
      },
    });
    assert.equal(createJob.status, 201);
    const jobId = createJob.body.data.id;

    // Dispatch 48 jobs in 6 parallel waves of 8 (zero overlap blocking via ALLOW concurrency)
    const totalJobs = 48;
    const waveSize = 8;
    const dispatchLatenciesMs: number[] = [];
    const runIds: string[] = [];
    const benchStart = performance.now();

    for (let offset = 0; offset < totalJobs; offset += waveSize) {
      const wavePromises = Array.from({ length: waveSize }, async (_, idx) => {
        const t0 = performance.now();
        const resp = await api<{ id: string }>(`/api/v1/jobs/${jobId}/run`, {
          method: 'POST',
          token: adminToken,
          body: { dryRun: true, envOverrides: { WAVE_SEQ: String(offset + idx) } },
        });
        const elapsed = performance.now() - t0;
        assert.equal(resp.status, 202, `Dispatch failed at #${offset + idx}: ${JSON.stringify(resp.body)}`);
        dispatchLatenciesMs.push(elapsed);
        return resp.body.data.id;
      });
      const waveIds = await Promise.all(wavePromises);
      runIds.push(...waveIds);
    }

    const terminalResults = await Promise.all(runIds.map((id) => waitForRunTerminal(id)));
    const benchDurationMs = Math.max(1, performance.now() - benchStart);
    await platform.logBatcher.flush();

    const succeeded = terminalResults.filter((r) => r.status === 'SUCCESS').length;
    assert.equal(succeeded, totalJobs, `Expected ${totalJobs} SUCCESS runs, got ${succeeded}`);

    const jobsPerMinute = Math.round((totalJobs / benchDurationMs) * 60_000);
    dispatchLatenciesMs.sort((a, b) => a - b);
    const p50 = Number(percentile(dispatchLatenciesMs, 50).toFixed(1));
    const p95 = Number(percentile(dispatchLatenciesMs, 95).toFixed(1));
    const p99 = Number(percentile(dispatchLatenciesMs, 99).toFixed(1));

    // Stress-test RunLogBatcher with 2,500 lines in a burst
    const statsBefore = platform.logBatcher.getStats();
    const burstRunId = runIds[0];
    const logStart = performance.now();
    for (let i = 0; i < 2500; i += 1) {
      platform.logBatcher.enqueue(burstRunId, 'stdout', `[BENCH] high-volume log line #${i + 1}`);
    }
    await platform.logBatcher.flush();
    const logFlushMs = Number((performance.now() - logStart).toFixed(1));
    const statsAfter = platform.logBatcher.getStats();

    const deltaLines = statsAfter.totalFlushedLines - statsBefore.totalFlushedLines;
    const deltaBatches = Math.max(1, statsAfter.totalFlushedBatches - statsBefore.totalFlushedBatches);
    const avgLinesPerBatch = Number((deltaLines / deltaBatches).toFixed(1));

    console.log(
      `[v3-benchmark] Dispatched & completed ${totalJobs} jobs in ${benchDurationMs.toFixed(0)}ms => ${jobsPerMinute} jobs/min | Dispatch latency P50=${p50}ms P95=${p95}ms P99=${p99}ms`
    );
    console.log(
      `[v3-benchmark] RunLogBatcher ingested ${deltaLines} lines in ${deltaBatches} batches (${avgLinesPerBatch} lines/batch, ${logFlushMs}ms, dropped=${statsAfter.droppedOverflowLines})`
    );

    assert.ok(jobsPerMinute >= 500, `Expected >= 500 jobs/min throughput, measured ${jobsPerMinute} jobs/min`);
    assert.equal(statsAfter.droppedOverflowLines, 0);
    assert.ok(deltaLines >= 2500);
    assert.ok(avgLinesPerBatch >= 25, `Expected batch compression >= 25 lines/batch, got ${avgLinesPerBatch}`);
  });

  it('2. Deuxfleurs Garage S3 (SigV4 path-style): probe, auto-offload, DB compaction, full hydration & SSRF guard', async () => {
    const objects = new Map<string, Buffer>();
    const authHeadersSeen: string[] = [];

    const mockGarage = http.createServer((req, res) => {
      const auth = String(req.headers.authorization ?? '');
      const payloadSha = String(req.headers['x-amz-content-sha256'] ?? '');
      authHeadersSeen.push(auth);

      if (!auth.startsWith('AWS4-HMAC-SHA256 ') || !auth.includes('/garage/s3/aws4_request')) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Invalid SigV4 header or region');
        return;
      }

      const key = (req.url || '/').replace(/^\/+/, '');
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const buf = Buffer.concat(chunks);
          const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
          if (payloadSha !== actualSha) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end('X-Amz-Content-SHA256 mismatch');
            return;
          }
          objects.set(key, buf);
          res.writeHead(200, { ETag: `"${actualSha.slice(0, 16)}"` });
          res.end();
        });
        return;
      }

      if (req.method === 'GET') {
        const found = objects.get(key);
        if (!found) {
          res.writeHead(404);
          res.end('NoSuchKey');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(found);
        return;
      }

      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });

    await new Promise<void>((resolve) => mockGarage.listen(0, '127.0.0.1', () => resolve()));
    const garageAddr = mockGarage.address();
    const garagePort = typeof garageAddr === 'object' && garageAddr ? garageAddr.port : 0;
    const garageEndpoint = `http://127.0.0.1:${garagePort}`;

    try {
      // SSRF guard must reject AWS cloud metadata IP
      const ssrfRes = await api('/api/v1/security/garage', {
        method: 'PUT',
        token: adminToken,
        body: {
          enabled: true,
          endpoint: 'http://169.254.169.254/latest/meta-data',
          region: 'garage',
          bucket: 'cronforge-logs',
          accessKeyId: 'GKTEST1234',
          secretAccessKey: 'super-secret-garage-key-123456',
          forcePathStyle: true,
        },
      });
      assert.equal(ssrfRes.status, 400);

      // SSRF guard must also reject IPv6 IMDS and credential-bearing endpoint URLs
      const ssrfIpv6 = await api('/api/v1/security/garage', {
        method: 'PUT',
        token: adminToken,
        body: {
          enabled: true,
          endpoint: 'http://[fd00:ec2::254]/latest/meta-data',
          region: 'garage',
          bucket: 'cronforge-logs',
          accessKeyId: 'GKTEST1234',
          secretAccessKey: 'super-secret-garage-key-123456',
          forcePathStyle: true,
        },
      });
      assert.equal(ssrfIpv6.status, 400);

      const credUrlRes = await api('/api/v1/security/garage', {
        method: 'PUT',
        token: adminToken,
        body: {
          enabled: true,
          endpoint: 'http://admin:secret@127.0.0.1:3900',
          region: 'garage',
          bucket: 'cronforge-logs',
          accessKeyId: 'GKTEST1234',
          secretAccessKey: 'super-secret-garage-key-123456',
          forcePathStyle: true,
        },
      });
      assert.equal(credUrlRes.status, 400);

      // Save valid Garage configuration (low line threshold = 60 for deterministic offload)
      const saveRes = await api<{ ready: boolean; config: { hasSecretKey: boolean } }>('/api/v1/security/garage', {
        method: 'PUT',
        token: adminToken,
        body: {
          enabled: true,
          endpoint: garageEndpoint,
          region: 'garage',
          bucket: 'cronforge-logs',
          accessKeyId: 'GK_CRONFORGE_TEST',
          secretAccessKey: 'garage_secret_key_for_sigv4_testing_only',
          forcePathStyle: true,
          offloadLineThreshold: 60,
          offloadByteThreshold: 4096,
        },
      });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.body.data.ready, true);
      assert.equal(saveRes.body.data.config.hasSecretKey, true);

      // Probe PUT/GET/DELETE round-trip
      const probeRes = await api<{ ok: boolean; latencyMs: number }>('/api/v1/security/garage/test', {
        method: 'POST',
        token: adminToken,
      });
      assert.equal(probeRes.status, 200);
      assert.equal(probeRes.body.data.ok, true);

      // Create & run a job emitting 130 stdout lines -> triggers automatic Garage offload
      const noisyJob = await api<{ id: string }>('/api/v1/jobs', {
        method: 'POST',
        token: adminToken,
        body: {
          name: 'Garage Offload Verbose Job',
          runtime: 'node',
          cronExpression: '0 0 * * *',
          timezone: 'UTC',
          scriptBody: 'for (let i = 1; i <= 130; i++) console.log(`GARAGE_LINE_${String(i).padStart(3, "0")} payload-data-ok`);',
        },
      });
      assert.equal(noisyJob.status, 201);

      const trigger = await api<{ id: string }>(`/api/v1/jobs/${noisyJob.body.data.id}/run`, {
        method: 'POST',
        token: adminToken,
        body: {},
      });
      assert.equal(trigger.status, 202);
      const runId = trigger.body.data.id;
      const done = await waitForRunTerminal(runId);
      assert.equal(done.status, 'SUCCESS');

      // Wait briefly for async offloadRunIfNeeded() to finish uploading & compacting DB
      let offloaded = false;
      for (let i = 0; i < 40; i += 1) {
        const check = await api<{ run: { logStorageBackend?: string; logLineCount?: number } }>(
          `/api/v1/runs/${runId}/logs`,
          { token: adminToken }
        );
        if (check.body.data.run.logStorageBackend === 'garage') {
          offloaded = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 75));
      }
      assert.equal(offloaded, true, 'Expected run logs to offload to Garage S3');
      assert.ok(objects.size >= 1, 'Expected gzipped NDJSON object stored in Garage S3');
      assert.ok(authHeadersSeen.length >= 4, 'Expected SigV4 signed requests');

      // Default GET /logs returns compacted DB tail (<= 50 lines)
      const tailRes = await api<{
        source: string;
        run: { logStorageBackend: string; logLineCount: number; logCompressedBytes: number };
        logs: Array<{ line: string }>;
      }>(`/api/v1/runs/${runId}/logs`, { token: adminToken });
      assert.equal(tailRes.status, 200);
      assert.equal(tailRes.body.data.source, 'db_tail');
      assert.ok(tailRes.body.data.logs.length <= 50, `Expected <= 50 DB tail lines, got ${tailRes.body.data.logs.length}`);
      assert.ok(tailRes.body.data.run.logLineCount >= 130);
      assert.ok(tailRes.body.data.run.logCompressedBytes > 0);

      // Hydrate full log from Garage S3 (?full=1)
      const fullRes = await api<{ source: string; logs: Array<{ line: string }> }>(
        `/api/v1/runs/${runId}/logs?full=1`,
        { token: adminToken }
      );
      assert.equal(fullRes.status, 200);
      assert.equal(fullRes.body.data.source, 'garage');
      assert.ok(fullRes.body.data.logs.length >= 130, `Expected >= 130 hydrated lines, got ${fullRes.body.data.logs.length}`);
      assert.ok(fullRes.body.data.logs.some((l) => l.line.includes('GARAGE_LINE_001')));
      assert.ok(fullRes.body.data.logs.some((l) => l.line.includes('GARAGE_LINE_130')));

      // Verify full plain-text download endpoint
      const dlRes = await fetch(`${baseUrl}/api/v1/runs/${runId}/logs/download`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(dlRes.status, 200);
      const dlText = await dlRes.text();
      assert.ok(dlText.includes('GARAGE_LINE_001'));
      assert.ok(dlText.includes('GARAGE_LINE_130'));
    } finally {
      // Disable Garage after test so subsequent tests don't hit closed mock server
      await api('/api/v1/security/garage', {
        method: 'PUT',
        token: adminToken,
        body: { enabled: false },
      });
      await new Promise<void>((resolve) => mockGarage.close(() => resolve()));
    }
  });

  it('3. Hybrid Merkle-Batch Audit Anchoring & Tamper Detection', async () => {
    const sealRes = await api<{
      sealedBatch: { id: string; firstAuditId: number; lastAuditId: number; leafCount: number; merkleRoot: string } | null;
      integrity: { ok: boolean; totalMerkleBatches: number; sealedRecords: number };
    }>('/api/v1/audit/merkle/seal', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(sealRes.status, 200);
    assert.ok(sealRes.body.data.sealedBatch && sealRes.body.data.sealedBatch.leafCount > 0);
    assert.equal(sealRes.body.data.integrity.ok, true);

    const verifyOk = await api<{ valid: boolean; merkle: { ok: boolean; merkleValid: boolean; totalMerkleBatches: number } }>(
      '/api/v1/audit/verify',
      { token: adminToken }
    );
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.body.data.valid, true);
    assert.equal(verifyOk.body.data.merkle.merkleValid, true);
    assert.ok(verifyOk.body.data.merkle.totalMerkleBatches >= 1);

    // Tamper with one sealed audit record via owner handle (cf_app blocks UPDATE on audit_logs)
    const targetId = sealRes.body.data.sealedBatch!.firstAuditId;
    const origRes = await platform.store.handle.executeRaw('SELECT id, action FROM audit_logs WHERE id = $1', [
      targetId,
    ]);
    const orig = { id: Number(origRes.rows[0].id), action: String(origRes.rows[0].action) };
    await platform.store.handle.executeRaw("UPDATE audit_logs SET action = 'TAMPERED_ACTION' WHERE id = $1", [orig.id]);

    try {
      const verifyBroken = await api<{
        valid: boolean;
        merkle: { ok: boolean; merkleValid: boolean; brokenBatchId: string | null; brokenAuditId: number | null };
      }>('/api/v1/audit/verify', { token: adminToken });
      assert.equal(verifyBroken.status, 200);
      assert.equal(verifyBroken.body.data.valid, false);
      assert.equal(verifyBroken.body.data.merkle.merkleValid, false);
      assert.ok(verifyBroken.body.data.merkle.brokenBatchId !== null);
      assert.equal(verifyBroken.body.data.merkle.brokenAuditId, orig.id);
    } finally {
      // Restore original audit action
      await platform.store.handle.executeRaw('UPDATE audit_logs SET action = $1 WHERE id = $2', [orig.action, orig.id]);
    }

    const verifyRestored = await api<{ valid: boolean; merkle: { ok: boolean; merkleValid: boolean } }>('/api/v1/audit/verify', {
      token: adminToken,
    });
    assert.equal(verifyRestored.body.data.valid, true);
    assert.equal(verifyRestored.body.data.merkle.merkleValid, true);
  });

  it('4. Server-Side Pagination (Jobs, Runs, Audit) & Windowed Scheduler Claim Limit', async () => {
    // Seed 25 extra jobs to verify multi-page slicing
    for (let i = 1; i <= 25; i += 1) {
      const r = await api('/api/v1/jobs', {
        method: 'POST',
        token: adminToken,
        body: {
          name: `Paginated Worker Job ${String(i).padStart(2, '0')}`,
          runtime: 'bash',
          cronExpression: '*/5 * * * *',
          timezone: 'UTC',
          scriptBody: 'echo ok',
        },
      });
      assert.equal(r.status, 201);
    }

    const p1 = await api<Array<{ id: string }>>('/api/v1/jobs?page=1&pageSize=10', { token: adminToken });
    const p2 = await api<Array<{ id: string }>>('/api/v1/jobs?page=2&pageSize=10', { token: adminToken });
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(p1.body.data.length, 10);
    assert.equal(p2.body.data.length, 10);
    assert.ok((p1.body.meta?.total ?? 0) >= 25);
    assert.ok((p1.body.meta?.totalPages ?? 0) >= 3);

    const p1Ids = new Set(p1.body.data.map((j) => j.id));
    for (const row of p2.body.data) {
      assert.equal(p1Ids.has(row.id), false, 'Page 1 and Page 2 must not overlap');
    }

    // Server-side search filtering must match the exact target job
    const searchRes = await api<Array<{ name: string }>>('/api/v1/jobs?page=1&pageSize=10&q=Paginated%20Worker%20Job%2005', {
      token: adminToken,
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.data.length, 1);
    assert.equal(searchRes.body.data[0].name, 'Paginated Worker Job 05');

    // Runs & Audit pagination
    const runsPage = await api<Array<{ id: string }>>('/api/v1/runs?page=1&pageSize=12', { token: adminToken });
    assert.equal(runsPage.status, 200);
    assert.equal(runsPage.body.data.length, 12);
    assert.ok((runsPage.body.meta?.total ?? 0) >= 48);

    const auditPage = await api<Array<{ id: number }>>('/api/v1/audit?page=1&pageSize=15', { token: adminToken });
    assert.equal(auditPage.status, 200);
    assert.equal(auditPage.body.data.length, 15);
    assert.ok((auditPage.body.meta?.total ?? 0) >= 25);

    // Windowed scheduler claim must strictly cap returned jobs
    const futureIso = new Date(Date.now() + 86_400_000 * 365).toISOString();
    const claimed = await platform.store.repos.jobs.claimDueJobsWindow(futureIso, 5);
    assert.ok(claimed.length <= 5 && claimed.length > 0, `Expected 1..5 claimed due jobs, got ${claimed.length}`);
  });

  it('5. Split Process Roles (CRONFORGE_ROLE=api), JetStream Status & Distributed Rate-Limit Buckets', async () => {
    const jsRes = await api<{ role: string; connected: boolean; streams: unknown[] }>('/api/v1/security/jetstream', {
      token: adminToken,
    });
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.body.data.role, 'all');

    // Distributed rate-limit bucket check
    const bucketKey = `load-test-rl-${Date.now()}`;
    const c1 = await platform.store.repos.operations.consumeRateLimit(bucketKey, 3, 60_000);
    const c2 = await platform.store.repos.operations.consumeRateLimit(bucketKey, 3, 60_000);
    const c3 = await platform.store.repos.operations.consumeRateLimit(bucketKey, 3, 60_000);
    const c4 = await platform.store.repos.operations.consumeRateLimit(bucketKey, 3, 60_000);
    assert.equal(c1.allowed, true);
    assert.equal(c2.allowed, true);
    assert.equal(c3.allowed, true);
    assert.equal(c4.allowed, false);
    assert.equal(c4.remaining, 0);

    // Boot a dedicated stateless API-only role control plane
    const apiOnlyPlatform = await createPlatform({
      memory: true,
      masterKey: crypto.randomBytes(32).toString('hex'),
      role: 'api',
    });
    const apiSrv = await new Promise<http.Server>((resolve) => {
      const s = apiOnlyPlatform.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = apiSrv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const healthRes = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      const healthBody = (await healthRes.json()) as {
        data: { role: string; schedulerEnabled: boolean };
      };
      assert.equal(healthRes.status, 200);
      assert.equal(healthBody.data.role, 'api');
      assert.equal(healthBody.data.schedulerEnabled, false);
    } finally {
      await new Promise<void>((resolve) => apiSrv.close(() => resolve()));
      await apiOnlyPlatform.close();
    }
  });
});
