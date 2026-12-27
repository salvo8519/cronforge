import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { createPlatform } from '../../server/platform.js';
import { extractContractShape, normalizePayload } from './normalizer.js';

const SNAPSHOT_DIR = path.resolve('tests/characterization/snapshots');
const UPDATE_SNAPSHOTS = process.env.UPDATE_SNAPSHOTS === '1';

function assertGoldenSnapshot(name: string, actual: unknown): void {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const filePath = path.join(SNAPSHOT_DIR, `${name}.json`);
  const serialized = `${JSON.stringify(actual, null, 2)}\n`;

  if (UPDATE_SNAPSHOTS || !fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, serialized, 'utf8');
    return;
  }

  const expected = fs.readFileSync(filePath, 'utf8');
  assert.equal(
    serialized,
    expected,
    `Golden snapshot mismatch for "${name}". Run UPDATE_SNAPSHOTS=1 npx tsx --test tests/characterization/api-contract.test.ts to update intentionally.`
  );
}

async function apiFetch(
  baseUrl: string,
  route: string,
  options?: { method?: string; token?: string; body?: unknown }
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (options?.token) headers.Authorization = `Bearer ${options.token}`;
  if (options?.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${route}`, {
    method: options?.method ?? 'GET',
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

test('API v1 characterization contract snapshots remain stable across refactors', async () => {
  const platform = await createPlatform({
    memory: true,
    masterKey: crypto.randomBytes(32).toString('hex'),
    startScheduler: false,
  });
  const server = platform.app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health contract
    const health = await apiFetch(baseUrl, '/api/v1/health');
    assert.equal(health.status, 200);
    assertGoldenSnapshot('health-shape', {
      status: health.status,
      envelopeKeys: Object.keys(health.json).sort(),
      api_version: health.json.api_version,
      success: health.json.success,
      dataKeys: Object.keys((health.json.data as Record<string, unknown>) ?? {}).sort(),
    });

    // 2. Unauthenticated 401 envelope
    const unauth = await apiFetch(baseUrl, '/api/v1/jobs');
    assert.equal(unauth.status, 401);
    assertGoldenSnapshot('error-401', {
      status: unauth.status,
      body: normalizePayload(unauth.json),
    });

    // 3. Demo login (platform_admin & auditor)
    const adminLogin = await apiFetch(baseUrl, '/api/v1/auth/demo-login', {
      method: 'POST',
      body: { role: 'platform_admin' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = (adminLogin.json.data as { sessionToken: string }).sessionToken;
    assertGoldenSnapshot('auth-demo-login-shape', {
      status: adminLogin.status,
      shape: extractContractShape(adminLogin.json),
    });

    const auditorLogin = await apiFetch(baseUrl, '/api/v1/auth/demo-login', {
      method: 'POST',
      body: { role: 'auditor' },
    });
    assert.equal(auditorLogin.status, 200);
    const auditorToken = (auditorLogin.json.data as { sessionToken: string }).sessionToken;

    // 4. Auth /me contract
    const me = await apiFetch(baseUrl, '/api/v1/auth/me', { token: adminToken });
    assert.equal(me.status, 200);
    assertGoldenSnapshot('auth-me-shape', {
      status: me.status,
      shape: extractContractShape(me.json),
    });

    // 5. RBAC 403 envelope (auditor creating job)
    const forbidden = await apiFetch(baseUrl, '/api/v1/jobs', {
      method: 'POST',
      token: auditorToken,
      body: {
        name: 'Forbidden Job',
        runtime: 'bash',
        cronExpression: '*/5 * * * *',
        scriptBody: 'echo forbidden',
      },
    });
    assert.equal(forbidden.status, 403);
    assertGoldenSnapshot('error-403', {
      status: forbidden.status,
      body: normalizePayload(forbidden.json),
    });

    // 6. Validation 400 envelope (invalid cron expression)
    const invalidJob = await apiFetch(baseUrl, '/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Bad Cron Job',
        runtime: 'bash',
        cronExpression: 'not-a-cron',
        scriptBody: 'echo bad',
      },
    });
    assert.equal(invalidJob.status, 400);
    assertGoldenSnapshot('error-400-validation-shape', {
      status: invalidJob.status,
      api_version: invalidJob.json.api_version,
      success: invalidJob.json.success,
      errorCode: (invalidJob.json.error as Record<string, unknown>)?.code,
    });

    // 7. Jobs CRUD + versions + trigger + runs + logs
    const jobsList = await apiFetch(baseUrl, '/api/v1/jobs?limit=5', { token: adminToken });
    assert.equal(jobsList.status, 200);
    assertGoldenSnapshot('jobs-list-shape', {
      status: jobsList.status,
      shape: extractContractShape(jobsList.json),
    });

    const createdJob = await apiFetch(baseUrl, '/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Characterization Echo Job',
        description: 'Locks API v1 job creation contract',
        runtime: 'bash',
        cronExpression: '0 4 * * *',
        timezone: 'UTC',
        timeoutSeconds: 30,
        scriptBody: '#!/usr/bin/env bash\necho "characterization-ok"',
      },
    });
    assert.equal(createdJob.status, 201);
    const createdJobId = (createdJob.json.data as { id: string }).id;
    assertGoldenSnapshot('jobs-create-normalized', {
      status: createdJob.status,
      body: normalizePayload(createdJob.json),
    });

    const jobVersions = await apiFetch(baseUrl, `/api/v1/jobs/${createdJobId}/versions`, {
      token: adminToken,
    });
    assert.equal(jobVersions.status, 200);
    assertGoldenSnapshot('jobs-versions-shape', {
      status: jobVersions.status,
      shape: extractContractShape(jobVersions.json),
    });

    const triggered = await apiFetch(baseUrl, `/api/v1/jobs/${createdJobId}/run`, {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(triggered.status, 202);
    const runId = (triggered.json.data as { id: string }).id;
    await platform.executor.waitForRunCompletion(runId, 10_000);

    const runLogs = await apiFetch(baseUrl, `/api/v1/runs/${runId}/logs`, { token: adminToken });
    assert.equal(runLogs.status, 200);
    assertGoldenSnapshot('runs-logs-shape', {
      status: runLogs.status,
      shape: extractContractShape(runLogs.json),
    });

    // 8. Secrets Vault (never leaks plaintext)
    const secretCreate = await apiFetch(baseUrl, '/api/v1/secrets', {
      method: 'POST',
      token: adminToken,
      body: {
        keyName: 'CHAR_TEST_SECRET',
        value: 'super-secret-value-never-exposed',
        description: 'Characterization test secret',
      },
    });
    assert.equal(secretCreate.status, 201);
    assert.ok(!JSON.stringify(secretCreate.json).includes('super-secret-value-never-exposed'));
    assertGoldenSnapshot('secrets-create-normalized', {
      status: secretCreate.status,
      body: normalizePayload(secretCreate.json),
    });

    // 9. Audit list & cryptographic chain verification
    const auditVerify = await apiFetch(baseUrl, '/api/v1/audit/verify', { token: adminToken });
    assert.equal(auditVerify.status, 200);
    assert.equal((auditVerify.json.data as { valid: boolean }).valid, true);
    assertGoldenSnapshot('audit-verify-shape', {
      status: auditVerify.status,
      shape: extractContractShape(auditVerify.json),
    });

    // 10. Core governance & operations read endpoints
    const [dashboard, securityOverview, dagGraph, roles, users, webhooks, apiKeys, retention] = await Promise.all([
      apiFetch(baseUrl, '/api/v1/dashboard/summary', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/security/overview', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/dag/graph', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/roles', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/users', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/webhooks', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/api-keys', { token: adminToken }),
      apiFetch(baseUrl, '/api/v1/security/retention', { token: adminToken }),
    ]);

    // Stabilize upcomingJobs order for shape extraction: `upcomingJobs` is ordered by
    // `nextRunAt ASC`, so between minutes :10-:14 and :40-:44 UTC the */15 job (which has a
    // seeded run) precedes the */10 job (which has no seeded runs), flipping `lastRunAt`/`lastRunStatus`
    // between "string" and "null". Placing the always-present */10 demo job first keeps the
    // contract shape check deterministic at every minute of the day.
    const dashboardData = (dashboard.json.data ?? {}) as Record<string, unknown>;
    const rawUpcoming = Array.isArray(dashboardData.upcomingJobs)
      ? (dashboardData.upcomingJobs as Array<Record<string, unknown>>)
      : [];
    const stabilizedUpcoming = [...rawUpcoming].sort((a, b) => {
      if (a.id === '11111111-1111-4111-8111-111111111109') return -1;
      if (b.id === '11111111-1111-4111-8111-111111111109') return 1;
      return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });
    const stabilizedDashboardJson = {
      ...dashboard.json,
      data: { ...dashboardData, upcomingJobs: stabilizedUpcoming },
    };

    assertGoldenSnapshot('domain-endpoints-shapes', {
      dashboard: { status: dashboard.status, shape: extractContractShape(stabilizedDashboardJson) },
      securityOverview: { status: securityOverview.status, shape: extractContractShape(securityOverview.json) },
      dagGraph: { status: dagGraph.status, shape: extractContractShape(dagGraph.json) },
      roles: { status: roles.status, shape: extractContractShape(roles.json) },
      users: { status: users.status, shape: extractContractShape(users.json) },
      webhooks: { status: webhooks.status, shape: extractContractShape(webhooks.json) },
      apiKeys: { status: apiKeys.status, shape: extractContractShape(apiKeys.json) },
      retention: { status: retention.status, shape: extractContractShape(retention.json) },
    });
  } finally {
    server.close();
    await platform.close();
  }
});
