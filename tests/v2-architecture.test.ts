import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ClusterLeaderCoordinator } from '../server/clusterLeader.js';
import { verifyEd25519SignatureOffline } from '../server/ed25519.js';
import { convertPlaceholdersToPg } from '../server/pgAdapter.js';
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
    const r = await api<{ status: string; exitCode: number | null; traceId?: string | null }>(
      `/api/v1/runs/${runId}/status`,
      { token: adminToken }
    );
    if (r.status === 200 && r.body.data.status !== 'RUNNING' && r.body.data.status !== 'QUEUED') {
      return r.body.data;
    }
    await new Promise((res) => setTimeout(res, 60));
  }
  throw new Error(`Run ${runId} did not finish within ${timeoutMs}ms`);
}

describe('CronForge v2 Enterprise Architecture, Security, Load & Chaos Suite', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-v2-test-'));
    const dbPath = path.join(tmpDir, 'cronforge-v2.db');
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

  it('1. Migration Engine: versioned schema, SHA-256 tamper detection, controlled rollback & re-apply, Postgres plan', async () => {
    const statusRes = await api<{
      status: { currentVersion: number; latestVersion: number; integrityOk: boolean; applied: Array<{ version: number; checksumSha256: string }> };
      repository: { dialect: string; connected: boolean; schemaVersion: number; integrityOk: boolean };
      registeredModels: string[];
      postgresPlan: Array<{ version: number; name: string; statementCount: number }>;
    }>('/api/v1/security/migrations', { token: adminToken });

    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body.data.status.currentVersion, 6);
    assert.equal(statusRes.body.data.status.latestVersion, 6);
    assert.equal(statusRes.body.data.status.integrityOk, true);
    assert.equal(statusRes.body.data.repository.connected, true);
    assert.ok(statusRes.body.data.registeredModels.length >= 36);
    assert.equal(statusRes.body.data.postgresPlan.length, 6);

    // Verify integrity + persisted Zod settings check
    const verifyOk = await api<{ valid: boolean; schemaIntegrity: { valid: boolean } }>('/api/v1/security/migrations/verify', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.body.data.valid, true);

    // Simulate SHA-256 tamper in schema_migrations and verify drift detection
    const origRow = platform.store.db
      .prepare('SELECT checksum_sha256 FROM schema_migrations WHERE version = 6')
      .get() as { checksum_sha256: string };
    platform.store.db
      .prepare("UPDATE schema_migrations SET checksum_sha256 = '0000tampered' WHERE version = 6")
      .run();

    const verifyDrift = await api<{
      valid: boolean;
      schemaIntegrity: { valid: boolean; driftedVersions: Array<{ version: number; name: string }> };
    }>(
      '/api/v1/security/migrations/verify',
      { method: 'POST', token: adminToken }
    );
    assert.equal(verifyDrift.body.data.valid, false);
    assert.equal(verifyDrift.body.data.schemaIntegrity.valid, false);
    assert.ok(verifyDrift.body.data.schemaIntegrity.driftedVersions.length >= 1);

    // Restore original checksum
    platform.store.db
      .prepare('UPDATE schema_migrations SET checksum_sha256 = ? WHERE version = 6')
      .run(origRow.checksum_sha256);

    // Rollback without confirm: true must fail Zod validation
    const badRollback = await api('/api/v1/security/migrations/rollback', {
      method: 'POST',
      token: adminToken,
      body: { confirm: false },
    });
    assert.equal(badRollback.status, 400);

    // Controlled rollback v6 -> v5, then re-apply v5 -> v6
    const rb = await api<{ rolledBackVersion: number; status: { currentVersion: number; pendingCount: number } }>(
      '/api/v1/security/migrations/rollback',
      { method: 'POST', token: adminToken, body: { confirm: true } }
    );
    assert.equal(rb.status, 200);
    assert.equal(rb.body.data.rolledBackVersion, 6);
    assert.equal(rb.body.data.status.currentVersion, 5);
    assert.equal(rb.body.data.status.pendingCount, 1);

    const reapply = await api<{ appliedVersions: number[]; status: { currentVersion: number } }>(
      '/api/v1/security/migrations/apply',
      { method: 'POST', token: adminToken }
    );
    assert.equal(reapply.status, 200);
    assert.equal(reapply.body.data.appliedVersions.length, 1);
    assert.equal(reapply.body.data.status.currentVersion, 6);

    // Verify Postgres placeholder translation (? -> $1, $2, ...)
    const translated = convertPlaceholdersToPg(
      "SELECT * FROM jobs WHERE status = ? AND name != '?' AND timeout_seconds > ?"
    );
    assert.equal(translated, "SELECT * FROM jobs WHERE status = $1 AND name != '?' AND timeout_seconds > $2");
  });

  it('2. Comprehensive Zod Data Model validation across API endpoints', async () => {
    const badLogin = await api('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'not-an-email', password: 'secret' },
    });
    assert.equal(badLogin.status, 400);
    assert.equal(badLogin.body.error?.code, 'VALIDATION_ERROR');

    const badJob = await api('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Bad Job', runtime: 'invalid_runtime', timeoutSeconds: 999999, scriptBody: 'echo hi' },
    });
    assert.equal(badJob.status, 400);

    const badMtls = await api('/api/v1/security/agent-mtls', {
      method: 'PUT',
      token: adminToken,
      body: { mode: 'required', allowedFingerprints: ['not-a-sha256'] },
    });
    assert.equal(badMtls.status, 400);

    const badTelemetry = await api('/api/v1/security/telemetry', {
      method: 'PUT',
      token: adminToken,
      body: { enabled: true, sampleRate: 5 },
    });
    assert.equal(badTelemetry.status, 400);
  });

  it('3. Typed DAG XCom data passing with automatic secret redaction', async () => {
    // Store a vault secret that parent accidentally emits via XCom
    const secretVal = 'cf_ultra_secret_xcom_token_999';
    const secRes = await api('/api/v1/secrets', {
      method: 'POST',
      token: adminToken,
      body: { keyName: 'XCOM_TEST_SECRET', value: secretVal, scope: 'global' },
    });
    assert.ok(secRes.status === 200 || secRes.status === 201);

    const parentRes = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'DAG XCom Producer',
        runtime: 'node',
        cronExpression: '0 0 1 1 *',
        timezone: 'UTC',
        status: 'PAUSED',
        secretKeys: ['XCOM_TEST_SECRET'],
        scriptBody: [
          `console.log('::cf-output key=batch_id value=batch-2026-04');`,
          `console.log('::cf-xcom ' + JSON.stringify({ key: 'metrics', value: { rows: 42, ok: true } }));`,
          `console.log('::cf-output key=leaked_token value=' + process.env.XCOM_TEST_SECRET);`,
        ].join('\n'),
      },
    });
    assert.equal(parentRes.status, 201);
    const parentId = parentRes.body.data.id;

    const childRes = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'DAG XCom Consumer',
        runtime: 'node',
        cronExpression: '0 0 1 1 *',
        timezone: 'UTC',
        status: 'ACTIVE',
        scriptBody: [
          `const batch = process.env.CRONFORGE_XCOM_BATCH_ID || '';`,
          `const metrics = JSON.parse(process.env.CRONFORGE_XCOM_METRICS || '{}');`,
          `const leaked = process.env.CRONFORGE_XCOM_LEAKED_TOKEN || '';`,
          `console.log('RECEIVED_BATCH=' + batch);`,
          `console.log('RECEIVED_ROWS=' + metrics.rows);`,
          `console.log('RECEIVED_LEAKED=' + leaked);`,
          `if (batch !== 'batch-2026-04' || metrics.rows !== 42 || leaked.includes('ultra_secret')) process.exit(2);`,
        ].join('\n'),
      },
    });
    assert.equal(childRes.status, 201);
    const childId = childRes.body.data.id;

    const depRes = await api('/api/v1/dag/dependencies', {
      method: 'POST',
      token: adminToken,
      body: { parentJobId: parentId, childJobId: childId, condition: 'ON_SUCCESS', joinMode: 'ALL_PARENTS' },
    });
    assert.equal(depRes.status, 201);

    const dispatch = await api<{ runId: string; workflowRunId: string }>(`/api/v1/jobs/${parentId}/dispatch`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    assert.equal(dispatch.status, 202);
    const workflowRunId = dispatch.body.data.workflowRunId;
    assert.ok(workflowRunId);

    const parentStatus = await waitForRunTerminal(dispatch.body.data.runId);
    assert.equal(parentStatus.status, 'SUCCESS');

    // Wait for downstream child run in the same workflow to complete
    let childRunId: string | null = null;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const runs = platform.store.db
        .prepare('SELECT id, status FROM job_runs WHERE workflow_run_id = ? AND job_id = ?')
        .all(workflowRunId, childId) as Array<{ id: string; status: string }>;
      if (runs.length > 0 && runs[0].status !== 'RUNNING' && runs[0].status !== 'QUEUED') {
        childRunId = runs[0].id;
        assert.equal(runs[0].status, 'SUCCESS');
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(childRunId, 'Downstream DAG child run did not execute');

    // Inspect workflow XCom artifacts via API
    const wfXcom = await api<Array<{ key: string; valueType: string; value: unknown; redacted: boolean }>>(
      `/api/v1/workflows/${workflowRunId}/xcom`,
      { token: adminToken }
    );
    assert.equal(wfXcom.status, 200);
    const byKey = new Map(wfXcom.body.data.map((e) => [e.key, e]));
    assert.equal(byKey.get('batch_id')?.value, 'batch-2026-04');
    assert.deepEqual(byKey.get('metrics')?.value, { rows: 42, ok: true });
    assert.equal(byKey.get('leaked_token')?.redacted, true);
    assert.equal(String(byKey.get('leaked_token')?.value).includes('ultra_secret'), false);
  });

  it('4. Asymmetric Ed25519 release signing, offline verification, key rotation & Agent mTLS enforcement', async () => {
    const keyRes = await api<{ publicKeyId: string; publicKeyPem: string; algorithm: string }>(
      '/api/v1/security/agent-signing-key',
      { token: adminToken }
    );
    assert.equal(keyRes.status, 200);
    assert.equal(keyRes.body.data.algorithm, 'Ed25519');
    assert.ok(keyRes.body.data.publicKeyPem.includes('BEGIN PUBLIC KEY'));

    const fakeSha = crypto.createHash('sha256').update('agent-binary-v2').digest('hex');
    const pubRes = await api<{
      id: string;
      version: string;
      platform: string;
      arch: string;
      downloadUrl: string;
      sha256: string;
      ed25519Signature: string;
      publicKeyId: string;
    }>('/api/v1/security/agent-releases', {
      method: 'POST',
      token: adminToken,
      body: {
        version: '2.0.0',
        platform: 'linux',
        arch: 'x64',
        downloadUrl: 'https://releases.cronforge.io/agent-2.0.0.tar.gz',
        sha256: fakeSha,
        notes: 'Ed25519 signed release',
      },
    });
    assert.equal(pubRes.status, 201);
    const manifest = pubRes.body.data;
    assert.ok(manifest.ed25519Signature);
    assert.equal(manifest.publicKeyId, keyRes.body.data.publicKeyId);

    // Offline verification with pinned Ed25519 public key (no shared HMAC secret)
    const canonical = `${manifest.version}|${manifest.platform}|${manifest.arch}|${manifest.downloadUrl}|${manifest.sha256}|0`;
    assert.equal(verifyEd25519SignatureOffline(canonical, manifest.ed25519Signature, keyRes.body.data.publicKeyPem), true);
    // Tampered SHA-256 MUST fail offline Ed25519 verification
    const tampered = `${manifest.version}|${manifest.platform}|${manifest.arch}|${manifest.downloadUrl}|${'f'.repeat(64)}|0`;
    assert.equal(verifyEd25519SignatureOffline(tampered, manifest.ed25519Signature, keyRes.body.data.publicKeyPem), false);

    // Rotate Ed25519 keypair
    const rotRes = await api<{ publicKeyId: string; publicKeyPem: string }>(
      '/api/v1/security/agent-signing-key/rotate',
      { method: 'POST', token: adminToken }
    );
    assert.equal(rotRes.status, 200);
    assert.notEqual(rotRes.body.data.publicKeyId, keyRes.body.data.publicKeyId);

    // Agent mTLS enforcement test
    const tokRes = await api<{ rawTokenOnce: string }>('/api/v1/security/agents/enrollment-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: 'mtls-agent-01', tags: ['mtls-zone'], expiresHours: 1 },
    });
    assert.equal(tokRes.status, 201);

    const certFp = crypto.createHash('sha256').update('agent-x509-client-cert').digest('hex');
    const enrollRes = await api<{ agent: { id: string }; agentTokenOnce: string; releasePublicKeyId: string }>(
      '/api/v1/agents/enroll',
      {
        method: 'POST',
        body: {
          enrollmentToken: tokRes.body.data.rawTokenOnce,
          name: 'mtls-agent-01',
          osPlatform: 'linux',
          arch: 'x64',
          clientCertFingerprint: certFp,
        },
      }
    );
    assert.equal(enrollRes.status, 201);
    assert.equal(enrollRes.body.data.releasePublicKeyId, rotRes.body.data.publicKeyId);
    const agentToken = enrollRes.body.data.agentTokenOnce;

    // Enable strict mTLS policy with trusted proxy header
    const mtlsPut = await api('/api/v1/security/agent-mtls', {
      method: 'PUT',
      token: adminToken,
      body: {
        mode: 'required',
        trustProxyHeader: true,
        proxyCertHeader: 'x-ssl-client-cert-sha256',
        allowedFingerprints: [certFp],
      },
    });
    assert.equal(mtlsPut.status, 200);

    // 1) Heartbeat without client cert header -> 403 MTLS_CERT_REQUIRED
    const hbNoCert = await api('/api/v1/agents/heartbeat', { method: 'POST', token: agentToken, body: {} });
    assert.equal(hbNoCert.status, 403);
    assert.equal(hbNoCert.body.error?.code, 'MTLS_CERT_REQUIRED');

    // 2) Heartbeat with wrong cert fingerprint -> 403 MTLS_FINGERPRINT_MISMATCH
    const hbWrongCert = await api('/api/v1/agents/heartbeat', {
      method: 'POST',
      token: agentToken,
      headers: { 'x-ssl-client-cert-sha256': 'a'.repeat(64) },
      body: {},
    });
    assert.equal(hbWrongCert.status, 403);
    assert.equal(hbWrongCert.body.error?.code, 'MTLS_FINGERPRINT_MISMATCH');

    // 3) Heartbeat with matching pinned cert fingerprint -> 200 & mtlsVerified = true
    const hbOk = await api<{ ok: boolean; releasePublicKeyPem: string }>('/api/v1/agents/heartbeat', {
      method: 'POST',
      token: agentToken,
      headers: { 'x-ssl-client-cert-sha256': certFp },
      body: {},
    });
    assert.equal(hbOk.status, 200);
    assert.ok(hbOk.body.data.releasePublicKeyPem.includes('BEGIN PUBLIC KEY'));

    // Reset mTLS mode back to off so subsequent chaos test can use standard agent token
    await api('/api/v1/security/agent-mtls', {
      method: 'PUT',
      token: adminToken,
      body: { mode: 'off', trustProxyHeader: false, allowedFingerprints: [] },
    });
  });

  it('5. OpenTelemetry W3C traceparent end-to-end propagation & span capture', async () => {
    const incomingTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const incomingParentSpan = '00f067aa0ba902b7';
    const incomingTraceparent = `00-${incomingTraceId}-${incomingParentSpan}-01`;

    const jobRes = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'OTel Trace Job',
        runtime: 'node',
        cronExpression: '0 0 1 1 *',
        timezone: 'UTC',
        status: 'PAUSED',
        scriptBody: `console.log('TRACE_ENV=' + process.env.CRONFORGE_TRACE_ID); console.log('TP=' + process.env.TRACEPARENT);`,
      },
    });
    assert.equal(jobRes.status, 201);

    const runRes = await api<{ id: string; traceId: string }>(`/api/v1/jobs/${jobRes.body.data.id}/run`, {
      method: 'POST',
      token: adminToken,
      headers: { traceparent: incomingTraceparent },
      body: {},
    });
    assert.equal(runRes.status, 202);
    assert.equal(runRes.body.data.traceId, incomingTraceId);
    assert.ok(runRes.headers.get('traceparent')?.startsWith(`00-${incomingTraceId}-`));

    const finished = await waitForRunTerminal(runRes.body.data.id);
    assert.equal(finished.status, 'SUCCESS');

    const logsRes = await api<{ logs: Array<{ line: string }> }>(`/api/v1/runs/${runRes.body.data.id}/logs`, {
      token: adminToken,
    });
    assert.ok(logsRes.body.data.logs.some((l) => l.line.includes(`TRACE_ENV=${incomingTraceId}`)));

    const testSpan = await api<{ ok: boolean; traceId: string; spanId: string }>('/api/v1/security/telemetry/test', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(testSpan.status, 200);
    assert.equal(testSpan.body.data.ok, true);
    assert.equal(testSpan.body.data.traceId.length, 32);

    const telGet = await api<{ recentSpans: Array<{ traceId: string }> }>('/api/v1/security/telemetry', {
      token: adminToken,
    });
    assert.equal(telGet.status, 200);
    assert.ok(telGet.body.data.recentSpans.some((s) => s.traceId === incomingTraceId));
  });

  it('6. Load Test: 20 concurrent parallel ALLOW dispatches + FORBID_OVERLAP burst contention', async () => {
    const allowJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Load Burst Parallel Job',
        runtime: 'node',
        cronExpression: '0 0 1 1 *',
        timezone: 'UTC',
        status: 'PAUSED',
        concurrencyPolicy: 'ALLOW',
        scriptBody: `console.log('ok-' + process.env.CRONFORGE_RUN_ID);`,
      },
    });
    assert.equal(allowJob.status, 201);

    // Fire 20 concurrent parallel async dispatches
    const burst = await Promise.all(
      Array.from({ length: 20 }, () =>
        api<{ runId: string }>(`/api/v1/jobs/${allowJob.body.data.id}/dispatch`, {
          method: 'POST',
          token: adminToken,
          body: {},
        })
      )
    );
    assert.equal(burst.filter((r) => r.status === 202).length, 20);
    const finished = await Promise.all(burst.map((r) => waitForRunTerminal(r.body.data.runId, 15_000)));
    assert.equal(finished.filter((r) => r.status === 'SUCCESS').length, 20);

    // FORBID_OVERLAP contention burst: 5 simultaneous dispatches on a 400ms job -> 1 x 202, 4 x 409
    const forbidJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Overlap Contention Job',
        runtime: 'node',
        cronExpression: '0 0 1 1 *',
        timezone: 'UTC',
        status: 'PAUSED',
        concurrencyPolicy: 'FORBID_OVERLAP',
        scriptBody: `setTimeout(() => console.log('done'), 350);`,
      },
    });
    assert.equal(forbidJob.status, 201);

    const contention = await Promise.all(
      Array.from({ length: 5 }, () =>
        api<{ runId: string }>(`/api/v1/jobs/${forbidJob.body.data.id}/dispatch`, {
          method: 'POST',
          token: adminToken,
          body: {},
        })
      )
    );
    const accepted = contention.filter((r) => r.status === 202);
    const conflicts = contention.filter((r) => r.status === 409);
    assert.equal(accepted.length, 1);
    assert.equal(conflicts.length, 4);
    await waitForRunTerminal(accepted[0].body.data.runId);
  });

  it('7. Chaos Test: HA Leader Election failover & crashed Remote Agent lease recovery', async () => {
    // Chaos 1: Two ClusterLeaderCoordinator nodes competing for the same lease
    const leaseName = 'chaos_scheduler_lease';
    const nodeA = new ClusterLeaderCoordinator(platform.store, leaseName, 15_000, 'node-chaos-alpha');
    const nodeB = new ClusterLeaderCoordinator(platform.store, leaseName, 15_000, 'node-chaos-beta');

    const resA = await nodeA.tryAcquireOrRenew();
    assert.equal(resA.isLeader, true);
    const resBBlocked = await nodeB.tryAcquireOrRenew();
    assert.equal(resBBlocked.isLeader, false, 'Standby node must NOT steal active leader lease');

    // Simulate node-alpha crash (lease expired in DB)
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    platform.store.db.prepare('UPDATE cluster_leases SET expires_at = ? WHERE lease_name = ?').run(pastIso, leaseName);

    const resB = await nodeB.tryAcquireOrRenew();
    assert.equal(resB.isLeader, true, 'Standby node must take over immediately after lease expiry');
    assert.equal(nodeB.getStatus().holderId, 'node-chaos-beta');

    // Chaos 2: Crashed remote agent leaving a RUNNING job locked -> SRE Watchdog reaps it to TIMEOUT + DLQ
    const tokRes = await api<{ rawTokenOnce: string }>('/api/v1/security/agents/enrollment-tokens', {
      method: 'POST',
      token: adminToken,
      body: { name: 'chaos-agent', tags: ['chaos-lan'], expiresHours: 1 },
    });
    const enrolled = await api<{ agent: { id: string }; agentTokenOnce: string }>('/api/v1/agents/enroll', {
      method: 'POST',
      body: { enrollmentToken: tokRes.body.data.rawTokenOnce, name: 'chaos-agent', osPlatform: 'linux', arch: 'x64' },
    });
    assert.equal(enrolled.status, 201);

    const remoteJob = await api<{ id: string }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Chaos Remote Job',
        runtime: 'bash',
        cronExpression: '0 0 1 1 *',
        timezone: 'UTC',
        status: 'PAUSED',
        targetAgentTag: 'chaos-lan',
        concurrencyPolicy: 'FORBID_OVERLAP',
        scriptBody: 'echo hello',
      },
    });
    assert.equal(remoteJob.status, 201);

    const queued = await api<{ runId: string }>(`/api/v1/jobs/${remoteJob.body.data.id}/dispatch`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    assert.equal(queued.status, 202);

    const claimed = await api<{ job: { runId: string } | null }>('/api/v1/agents/claim', {
      method: 'POST',
      token: enrolled.body.data.agentTokenOnce,
      body: {},
    });
    assert.equal(claimed.body.data.job?.runId, queued.body.data.runId);

    // Simulate sudden host crash: backdate last_heartbeat_at by 5 minutes
    const deadTs = new Date(Date.now() - 5 * 60_000).toISOString();
    platform.store.db.prepare('UPDATE remote_agents SET last_heartbeat_at = ? WHERE id = ?').run(deadTs, enrolled.body.data.agent.id);

    const reap = await api<{ reaped: number }>('/api/v1/security/sre/reap-leases', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(reap.status, 200);
    assert.ok(reap.body.data.reaped >= 1);

    const reapedRun = await api<{ status: string }>(`/api/v1/runs/${queued.body.data.runId}/status`, {
      token: adminToken,
    });
    assert.equal(reapedRun.body.data.status, 'TIMEOUT');
  });
});
