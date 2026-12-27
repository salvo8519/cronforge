import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ClusterLeaderCoordinator } from '../server/clusterLeader.js';
import { SEED_JOB_IDS } from '../server/db.js';
import { normalizeSshFingerprint } from '../server/nativeConnectors.js';
import { createPlatform } from '../server/platform.js';

function createTestPlatform() {
  const masterKey = crypto.randomBytes(32).toString('hex');
  return createPlatform({
    memory: true,
    masterKey,
    startScheduler: false,
  });
}

async function loginAsAdmin(baseUrl: string): Promise<{ token: string; csrfToken: string }> {
  const res = await fetch(`${baseUrl}/api/v1/auth/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'platform_admin' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    success: boolean;
    data: { sessionToken: string; csrfToken: string };
  };
  assert.equal(body.success, true);
  return { token: body.data.sessionToken, csrfToken: body.data.csrfToken };
}

function authHeaders(auth: { token: string; csrfToken: string }): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${auth.token}`,
    'X-CSRF-Token': auth.csrfToken,
    'X-Requested-With': 'CronForge',
  };
}

test('Enterprise Pillar 1: Async Dispatch (202), Status Polling, Callback SSRF guard & Interactive NAS Connector Test', async () => {
  const platform = await createTestPlatform();
  const server = platform.app.listen(0);
  const tmpNasDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cronforge-nas-test-'));

  try {
    await fs.writeFile(path.join(tmpNasDir, 'invoice_2026.csv'), 'id,amount\n1,420.50\n', 'utf8');
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const auth = await loginAsAdmin(baseUrl);

    // 1. Callback SSRF protection on async dispatch
    const blockedRes = await fetch(`${baseUrl}/api/v1/jobs/${SEED_JOB_IDS.healthCheck}/dispatch`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({ callbackUrl: 'http://127.0.0.1:8080/internal-hook' }),
    });
    assert.equal(blockedRes.status, 400);
    const blockedBody = (await blockedRes.json()) as { error: { code: string } };
    assert.equal(blockedBody.error.code, 'INVALID_CALLBACK_URL');

    // 2. Async dispatch returns 202 Accepted with polling URL & correlationId
    const dispatchRes = await fetch(`${baseUrl}/api/v1/jobs/${SEED_JOB_IDS.healthCheck}/dispatch`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({ correlationId: 'erp-order-901', workflowRunId: 'wf_erp_901' }),
    });
    assert.equal(dispatchRes.status, 202);
    const dispatched = (await dispatchRes.json()) as {
      data: { runId: string; statusUrl: string; correlationId: string; workflowRunId: string };
    };
    assert.equal(dispatched.data.correlationId, 'erp-order-901');
    assert.equal(dispatched.data.workflowRunId, 'wf_erp_901');

    // 3. Poll /api/v1/runs/:runId/status until terminal
    let statusPayload: { status: string; terminal: boolean; correlationId: string | null } | null = null;
    for (let i = 0; i < 40; i++) {
      const stRes = await fetch(`${baseUrl}${dispatched.data.statusUrl}`, {
        headers: authHeaders(auth),
      });
      assert.equal(stRes.status, 200);
      const stBody = (await stRes.json()) as {
        data: { status: string; terminal: boolean; correlationId: string | null };
      };
      statusPayload = stBody.data;
      if (statusPayload.terminal) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(statusPayload);
    assert.equal(statusPayload.terminal, true);
    assert.equal(statusPayload.status, 'SUCCESS');
    assert.equal(statusPayload.correlationId, 'erp-order-901');

    // 4. Register allowlisted NAS mount & test connection via POST /api/v1/connectors/test
    const mountRes = await fetch(`${baseUrl}/api/v1/security/mounts`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({
        name: 'NAS Test Share',
        hostPath: tmpNasDir,
        containerPath: '/data/nas-test',
        accessMode: 'rw',
      }),
    });
    assert.equal(mountRes.status, 201);
    const mountId = ((await mountRes.json()) as { data: { id: string } }).data.id;

    const testOkRes = await fetch(`${baseUrl}/api/v1/connectors/test`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({
        runtime: 'native_files',
        scriptBody: JSON.stringify({
          operation: 'list_files',
          sourcePath: tmpNasDir,
          destinationPath: tmpNasDir,
        }),
        allowedMountIds: [mountId],
      }),
    });
    assert.equal(testOkRes.status, 200);
    const testOk = (await testOkRes.json()) as {
      data: { ok: boolean; latencyMs: number; summary: string; details: { sampleFiles?: string[] } };
    };
    assert.equal(testOk.data.ok, true);
    assert.ok(testOk.data.latencyMs >= 0);
    assert.ok(testOk.data.details.sampleFiles?.includes('invoice_2026.csv'));

    // Out-of-allowlist NAS path must fail test cleanly
    const testFailRes = await fetch(`${baseUrl}/api/v1/connectors/test`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({
        runtime: 'native_files',
        scriptBody: JSON.stringify({
          operation: 'list_files',
          sourcePath: '/etc',
        }),
        allowedMountIds: [mountId],
      }),
    });
    assert.equal(testFailRes.status, 200);
    const testFail = (await testFailRes.json()) as { data: { ok: boolean } };
    assert.equal(testFail.data.ok, false);

    // 5. Verify SSH Host Key Fingerprint normalization helper
    const digest = crypto.createHash('sha256').update('ssh-ed25519-sample-key').digest('base64').replace(/=+$/, '');
    assert.equal(normalizeSshFingerprint(`SHA256:${digest}=`).value, `SHA256:${digest}`);
  } finally {
    server.close();
    await platform.close();
    await fs.rm(tmpNasDir, { recursive: true, force: true });
  }
});

test('Enterprise Pillar 2: DAG Fan-Out, ALL_PARENTS Fan-In Join & DFS Cycle Prevention', async () => {
  const platform = await createTestPlatform();
  const server = platform.app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const auth = await loginAsAdmin(baseUrl);

    const createJob = async (name: string) => {
      const res = await fetch(`${baseUrl}/api/v1/jobs`, {
        method: 'POST',
        headers: authHeaders(auth),
        body: JSON.stringify({
          name,
          runtime: 'bash',
          cronExpression: '0 0 * * *',
          timezone: 'UTC',
          scriptBody: `#!/usr/bin/env bash\necho "DAG node ${name} ok"`,
          isolationMode: 'local',
        }),
      });
      assert.equal(res.status, 201);
      return ((await res.json()) as { data: { id: string } }).data.id;
    };

    const jobA = await createJob('DAG Root A');
    const jobB = await createJob('DAG Branch B');
    const jobC = await createJob('DAG Branch C');
    const jobD = await createJob('DAG Join D');

    const link = async (parentJobId: string, childJobId: string, joinMode = 'ALL_PARENTS') =>
      fetch(`${baseUrl}/api/v1/dag/dependencies`, {
        method: 'POST',
        headers: authHeaders(auth),
        body: JSON.stringify({ parentJobId, childJobId, condition: 'ON_SUCCESS', joinMode }),
      });

    assert.equal((await link(jobA, jobB)).status, 201);
    assert.equal((await link(jobA, jobC)).status, 201);
    assert.equal((await link(jobB, jobD, 'ALL_PARENTS')).status, 201);
    assert.equal((await link(jobC, jobD, 'ALL_PARENTS')).status, 201);

    // Cycle D -> A must be rejected
    const cycleRes = await link(jobD, jobA);
    assert.equal(cycleRes.status, 400);

    // Trigger root A with an explicit workflowRunId
    const wfId = 'wf_diamond_e2e';
    const dispatchRes = await fetch(`${baseUrl}/api/v1/jobs/${jobA}/dispatch`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({ workflowRunId: wfId }),
    });
    assert.equal(dispatchRes.status, 202);

    // Wait until Join D completes in this workflow
    let joinDone = false;
    for (let i = 0; i < 60; i++) {
      const res = await platform.store.handle.executeRaw(
        `SELECT status FROM job_runs WHERE job_id = $1 AND workflow_run_id = $2`,
        [jobD, wfId]
      );
      if (res.rows[0]?.status === 'SUCCESS') {
        joinDone = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(joinDone, true, 'DAG join node D should have executed after both B and C succeeded');

    const wfRunsRes = await platform.store.handle.executeRaw(
      `SELECT job_id, trigger, status FROM job_runs WHERE workflow_run_id = $1`,
      [wfId]
    );
    const wfRuns = wfRunsRes.rows as Array<{ job_id: string; trigger: string; status: string }>;
    assert.equal(wfRuns.length, 4, 'Diamond DAG must execute A, B, C, D exactly once each');
    assert.equal(wfRuns.filter((r) => r.status === 'SUCCESS').length, 4);
    assert.equal(wfRuns.filter((r) => r.trigger === 'DAG').length, 3);

    // Graph snapshot returns topological levels
    const graphRes = await fetch(`${baseUrl}/api/v1/dag/graph`, { headers: authHeaders(auth) });
    assert.equal(graphRes.status, 200);
    const graph = (await graphRes.json()) as {
      data: {
        nodes: Array<{ id: string; level: number }>;
        recentWorkflows: Array<{ workflowRunId: string; succeeded: number }>;
      };
    };
    const levelOf = (id: string) => graph.data.nodes.find((n) => n.id === id)?.level;
    assert.equal(levelOf(jobA), 0);
    assert.equal(levelOf(jobB), 1);
    assert.equal(levelOf(jobC), 1);
    assert.equal(levelOf(jobD), 2);
    assert.ok(graph.data.recentWorkflows.some((w) => w.workflowRunId === wfId && w.succeeded === 4));
  } finally {
    server.close();
    await platform.close();
  }
});

test('Enterprise Pillar 3: KMS Backup Re-encryption, Transactional Restore & Bounded DB Retention Pruning', async () => {
  const platform = await createTestPlatform();
  const server = platform.app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const auth = await loginAsAdmin(baseUrl);

    // 1. Create backup snapshot v1
    const bkpRes = await fetch(`${baseUrl}/api/v1/security/backups`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({ label: 'Pre-rotation baseline' }),
    });
    assert.equal(bkpRes.status, 201);
    const backupId = ((await bkpRes.json()) as { data: { id: string } }).data.id;

    // 2. Rotate KMS keys and verify backups are atomically re-encrypted too
    const rotRes = await fetch(`${baseUrl}/api/v1/security/kms/rotate`, {
      method: 'POST',
      headers: authHeaders(auth),
    });
    assert.equal(rotRes.status, 200);
    const rotData = (await rotRes.json()) as {
      data: { newVersion: number; reencryptedBackups: number };
    };
    assert.equal(rotData.data.newVersion, 2);
    assert.ok(rotData.data.reencryptedBackups >= 1);

    // 3. Mutate an existing job name, then restore snapshot transactionally
    await platform.store.handle.executeRaw(`UPDATE jobs SET name = 'MUTATED_NAME' WHERE id = $1`, [
      SEED_JOB_IDS.healthCheck,
    ]);
    const restoreRes = await fetch(`${baseUrl}/api/v1/security/backups/${backupId}/restore`, {
      method: 'POST',
      headers: authHeaders(auth),
    });
    assert.equal(restoreRes.status, 200);
    const restoredJob = await platform.store.repos.jobs.getJobById(SEED_JOB_IDS.healthCheck);
    assert.ok(restoredJob);
    assert.notEqual(restoredJob.name, 'MUTATED_NAME');

    // 4. Seed expired sessions + old terminal run + open DLQ run, then run Retention Prune
    const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60_000).toISOString();
    await platform.store.handle.executeRaw(
      `INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at)
       VALUES ('expired_hash_1', 'usr_admin', 'csrf', $1::timestamptz, $2::timestamptz)`,
      [oldDate, oldDate]
    );

    await platform.store.handle.executeRaw(
      `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, worker, execution_mode, attempt, max_attempts, env_overrides_json, started_at, finished_at)
       VALUES ('run_old_prunable', $1, 1, 'MANUAL', 'SUCCESS', 0, 'local', 'local-sandbox', 1, 1, '{}', $2::timestamptz, $3::timestamptz),
              ('run_old_dlq_protected', $4, 1, 'MANUAL', 'FAILED', 0, 'local', 'local-sandbox', 1, 1, '{}', $5::timestamptz, $6::timestamptz)`,
      [SEED_JOB_IDS.healthCheck, oldDate, oldDate, SEED_JOB_IDS.healthCheck, oldDate, oldDate]
    );

    await platform.store.handle.executeRaw(
      `INSERT INTO job_dlq (id, run_id, job_id, exit_code, error_code, error_summary, env_overrides_json, replayed, created_at)
       VALUES ('dlq_keep_1', 'run_old_dlq_protected', $1, 1, 'EXIT_1', 'fail', '{}', 0, $2::timestamptz)`,
      [SEED_JOB_IDS.healthCheck, oldDate]
    );

    const pruneRes = await fetch(`${baseUrl}/api/v1/security/retention/prune`, {
      method: 'POST',
      headers: authHeaders(auth),
    });
    assert.equal(pruneRes.status, 200);
    const pruneReport = (await pruneRes.json()) as {
      data: { prunedSessions: number; prunedJobRuns: number };
    };
    assert.ok(pruneReport.data.prunedSessions >= 1);
    assert.ok(pruneReport.data.prunedJobRuns >= 1);

    // Prunable run gone, open DLQ run preserved
    assert.equal(await platform.store.repos.jobs.getRunById('run_old_prunable'), null);
    assert.ok(await platform.store.repos.jobs.getRunById('run_old_dlq_protected'));

    // Audit chain remains valid after all transactional operations
    const auditVerifyRes = await fetch(`${baseUrl}/api/v1/audit/verify`, { headers: authHeaders(auth) });
    assert.equal(auditVerifyRes.status, 200);
    const auditVerify = (await auditVerifyRes.json()) as { data: { valid: boolean } };
    assert.equal(auditVerify.data.valid, true);
  } finally {
    server.close();
    await platform.close();
  }
});

test('Enterprise Pillar 4: HA Leader Election Contention, SQL Tag Queue & SRE Lease Watchdog', async () => {
  const platform = await createTestPlatform();
  const server = platform.app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const auth = await loginAsAdmin(baseUrl);

    // 1. Two leader coordinators competing for the same lease on SQLite
    const nodeA = new ClusterLeaderCoordinator(platform.store, 'test-scheduler-lease', 30_000, 'ctrl-node-A');
    const nodeB = new ClusterLeaderCoordinator(platform.store, 'test-scheduler-lease', 30_000, 'ctrl-node-B');

    assert.equal((await nodeA.tryAcquireOrRenew()).isLeader, true);
    assert.equal((await nodeB.tryAcquireOrRenew()).isLeader, false);
    assert.equal(nodeA.getStatus().isLeader, true);
    assert.equal(nodeB.getStatus().isLeader, false);

    await nodeA.stop();
    assert.equal((await nodeB.tryAcquireOrRenew()).isLeader, true);
    assert.equal(nodeB.getStatus().isLeader, true);
    await nodeB.stop();

    // 2. Direct SQL tag-filtered queue avoids head-of-line blocking beyond 25 queued runs
    const now = new Date().toISOString();
    await platform.store.handle.executeRaw(
      `INSERT INTO jobs (id, name, slug, description, tags_json, runtime, status, cron_expression, timezone, timeout_seconds, max_retries, retry_backoff_sec, concurrency_policy, expected_exit_code, secret_keys_json, target_agent_tag, current_version, script_body, created_at, updated_at)
       VALUES ('job_tag_other', 'Other Tag', 'other-tag', '', '[]', 'bash', 'ACTIVE', '0 0 * * *', 'UTC', 30, 0, 5, 'ALLOW', 0, '[]', 'dc-rome', 1, 'echo 1', $1::timestamptz, $2::timestamptz),
              ('job_tag_milano', 'Milano Tag', 'milano-tag', '', '[]', 'bash', 'ACTIVE', '0 0 * * *', 'UTC', 30, 0, 5, 'ALLOW', 0, '[]', 'lan-milano', 1, 'echo 2', $3::timestamptz, $4::timestamptz)`,
      [now, now, now, now]
    );

    for (let i = 0; i < 35; i++) {
      const ts = new Date(Date.now() - 60_000 + i * 100).toISOString();
      await platform.store.handle.executeRaw(
        `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, worker, execution_mode, attempt, max_attempts, env_overrides_json, started_at)
         VALUES ($1, 'job_tag_other', 1, 'MANUAL', 'QUEUED', 0, 'remote-agent', 'remote-agent', 1, 1, '{}', $2::timestamptz)`,
        [`run_block_${i}`, ts]
      );
      await platform.store.handle.executeRaw(
        `INSERT INTO agent_dispatch_queue (run_id, target_tag, payload_ciphertext, status, created_at)
         VALUES ($1, 'dc-rome', 'v1:dummy', 'PENDING', $2::timestamptz)`,
        [`run_block_${i}`, ts]
      );
    }
    const targetTs = new Date().toISOString();
    await platform.store.handle.executeRaw(
      `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, worker, execution_mode, attempt, max_attempts, env_overrides_json, started_at)
       VALUES ('run_target_milano', 'job_tag_milano', 1, 'MANUAL', 'QUEUED', 0, 'remote-agent', 'remote-agent', 1, 1, '{}', $1::timestamptz)`,
      [targetTs]
    );
    await platform.store.handle.executeRaw(
      `INSERT INTO agent_dispatch_queue (run_id, target_tag, payload_ciphertext, status, created_at)
       VALUES ('run_target_milano', 'lan-milano', 'v1:dummy', 'PENDING', $1::timestamptz)`,
      [targetTs]
    );

    const found = await platform.agentTransport.findPendingForTags(['lan-milano']);
    assert.ok(found);
    assert.equal(found.runId, 'run_target_milano');

    // 3. SRE Lease Watchdog reaps orphaned RUNNING remote run & routes to DLQ
    const expiredTs = new Date(Date.now() - 600_000).toISOString();
    await platform.store.handle.executeRaw(
      `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, worker, execution_mode, agent_id, attempt, max_attempts, env_overrides_json, started_at)
       VALUES ('run_orphan_lease', 'job_tag_milano', 1, 'MANUAL', 'RUNNING', 0, 'agent:dead', 'remote-agent', 'agt_dead', 1, 1, '{}', $1::timestamptz)`,
      [expiredTs]
    );
    await platform.store.handle.executeRaw(
      `INSERT INTO agent_dispatch_queue (run_id, agent_id, target_tag, payload_ciphertext, status, claimed_at, created_at)
       VALUES ('run_orphan_lease', 'agt_dead', 'lan-milano', 'v1:dummy', 'CLAIMED', $1::timestamptz, $2::timestamptz)`,
      [expiredTs, expiredTs]
    );

    const reapRes = await fetch(`${baseUrl}/api/v1/security/sre/reap-leases`, {
      method: 'POST',
      headers: authHeaders(auth),
    });
    assert.equal(reapRes.status, 200);
    const reapBody = (await reapRes.json()) as { data: { reaped: number } };
    assert.equal(reapBody.data.reaped, 1);

    const reapedRun = await platform.store.repos.jobs.getRunById('run_orphan_lease');
    assert.ok(reapedRun);
    assert.equal(reapedRun.status, 'TIMEOUT');
    const dlqItems = await platform.store.repos.jobs.listDlq(false);
    const dlqRow = dlqItems.find((item) => item.runId === 'run_orphan_lease');
    assert.equal(dlqRow?.errorCode, 'TIMEOUT');
    assert.ok(dlqRow?.errorSummary.toLowerCase().includes('lease expired'));
  } finally {
    server.close();
    await platform.close();
  }
});

test('Enterprise Pillar 5: Single-Use SSE Tickets, Legacy ?token= Rejection, /metrics & /api/docs Protection & Signed Agent Releases', async () => {
  const platform = await createTestPlatform();
  const server = platform.app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const auth = await loginAsAdmin(baseUrl);

    // 1. Legacy ?token= query param must be rejected on SSE stream
    const legacyRes = await fetch(`${baseUrl}/api/v1/events/stream?token=${encodeURIComponent(auth.token)}`);
    assert.equal(legacyRes.status, 401);

    // 2. Single-use 30s SSE handshake ticket succeeds ONCE and rejects replay
    const ticketRes = await fetch(`${baseUrl}/api/v1/events/ticket`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({ scope: 'events' }),
    });
    assert.equal(ticketRes.status, 201);
    const ticket = ((await ticketRes.json()) as { data: { ticket: string } }).data.ticket;

    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/v1/events/stream?ticket=${encodeURIComponent(ticket)}`, {
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    ac.abort();

    const replayRes = await fetch(`${baseUrl}/api/v1/events/stream?ticket=${encodeURIComponent(ticket)}`);
    assert.equal(replayRes.status, 401);

    // 3. Protect /metrics & /api/docs
    const epRes = await fetch(`${baseUrl}/api/v1/security/endpoints`, {
      method: 'PUT',
      headers: authHeaders(auth),
      body: JSON.stringify({
        protectMetrics: true,
        protectApiDocs: true,
        allowLocalhostMetricsWithoutToken: false,
        rotateMetricsToken: true,
      }),
    });
    assert.equal(epRes.status, 200);
    const metricsToken = ((await epRes.json()) as { data: { rawMetricsTokenOnce: string } }).data.rawMetricsTokenOnce;
    assert.ok(metricsToken.startsWith('cf_metrics_'));

    assert.equal((await fetch(`${baseUrl}/metrics`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/docs`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/v1/openapi.json`)).status, 401);

    const okMetrics = await fetch(`${baseUrl}/metrics`, {
      headers: { Authorization: `Bearer ${metricsToken}` },
    });
    assert.equal(okMetrics.status, 200);
    const metricsText = await okMetrics.text();
    assert.ok(metricsText.includes('cronforge_cluster_is_leader'));

    const okDocs = await fetch(`${baseUrl}/api/v1/openapi.json`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    assert.equal(okDocs.status, 200);

    // 4. Enroll agent, patch concurrency, publish signed release manifest, and verify heartbeat delivery
    const enrollTokRes = await fetch(`${baseUrl}/api/v1/security/agents/enrollment-tokens`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({ name: 'linux-fleet-01', tags: ['eu-west'], expiresHours: 4 }),
    });
    assert.equal(enrollTokRes.status, 201);
    const rawEnrollToken = ((await enrollTokRes.json()) as { data: { rawTokenOnce: string } }).data.rawTokenOnce;

    const enrollRes = await fetch(`${baseUrl}/api/v1/agents/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enrollmentToken: rawEnrollToken,
        name: 'linux-fleet-01',
        osPlatform: 'linux',
        arch: 'x64',
        runnerVersion: '1.0.0',
      }),
    });
    assert.equal(enrollRes.status, 201);
    const enrolled = (await enrollRes.json()) as { data: { agent: { id: string }; agentTokenOnce: string } };

    const patchRes = await fetch(`${baseUrl}/api/v1/security/agents/${enrolled.data.agent.id}`, {
      method: 'PATCH',
      headers: authHeaders(auth),
      body: JSON.stringify({ maxConcurrentJobs: 8 }),
    });
    assert.equal(patchRes.status, 200);

    const fakeSha = crypto.createHash('sha256').update('cronforge-agent-2.0.0-binary').digest('hex');
    const relRes = await fetch(`${baseUrl}/api/v1/security/agent-releases`, {
      method: 'POST',
      headers: authHeaders(auth),
      body: JSON.stringify({
        version: '2.0.0',
        platform: 'linux',
        arch: 'x64',
        downloadUrl: 'https://github.com/cronforge/cronforge/releases/download/v2.0.0/cronforge-agent-linux-x64.tar.gz',
        sha256: fakeSha,
        notes: 'Parallel semaphore & JetStream pull consumer',
        mandatory: true,
      }),
    });
    assert.equal(relRes.status, 201);
    const manifest = ((await relRes.json()) as { data: { id: string; signatureHex: string } }).data;
    assert.equal(manifest.signatureHex.length, 64);

    // Heartbeat returns both maxConcurrentJobs=8 and pendingUpdate=v2.0.0
    const hbRes = await fetch(`${baseUrl}/api/v1/agents/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${enrolled.data.agentTokenOnce}`,
      },
      body: JSON.stringify({ runnerVersion: '1.0.0', transportMode: 'https-sse' }),
    });
    assert.equal(hbRes.status, 200);
    const hbBody = (await hbRes.json()) as {
      data: { maxConcurrentJobs: number; pendingUpdate: { id: string; version: string } | null };
    };
    assert.equal(hbBody.data.maxConcurrentJobs, 8);
    assert.equal(hbBody.data.pendingUpdate?.version, '2.0.0');

    // Agent verifies HMAC signature of manifest
    const verifyRes = await fetch(`${baseUrl}/api/v1/agents/releases/${manifest.id}/verify`, {
      headers: { Authorization: `Bearer ${enrolled.data.agentTokenOnce}` },
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as { data: { valid: boolean } };
    assert.equal(verifyBody.data.valid, true);
  } finally {
    server.close();
    await platform.close();
  }
});
