import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createDatabaseHandle } from '../server/db/client.js';
import { createPlatform } from '../server/platform.js';

/**
 * Problem 3 regression proof (multi-replica shared PostgreSQL 18 state).
 *
 * Previously (pre-cutover), separate API and Scheduler processes used local SQLite files,
 * causing split-brain where jobs, sessions, KMS keys, leader leases, and audit records
 * were invisible across replicas.
 *
 * Post-cutover (PostgreSQL 18 single dialect):
 * - An API replica (`role: 'api'`) creates a scheduled job via HTTP.
 * - A separate Scheduler replica (`role: 'scheduler'`) sharing the same PostgreSQL 18 database
 *   immediately sees, claims, and executes the job on its tick.
 * - The API replica observes the completed run, and a second API replica recognizes
 *   the login session created on the first API replica.
 */
test('Problem 3 resolved: API replica and Scheduler replica share PostgreSQL 18 state without split-brain', async () => {
  const sharedHandle = await createDatabaseHandle({ memory: true });
  const masterKey = crypto.randomBytes(32).toString('hex');

  const apiReplica1 = await createPlatform({
    dbHandle: sharedHandle,
    masterKey,
    role: 'api',
    startScheduler: false,
  });

  const apiReplica2 = await createPlatform({
    dbHandle: sharedHandle,
    masterKey,
    role: 'api',
    startScheduler: false,
    seed: false,
    migrateOnStart: false,
  });

  const schedulerReplica = await createPlatform({
    dbHandle: sharedHandle,
    masterKey,
    role: 'scheduler',
    startScheduler: false,
    seed: false,
    migrateOnStart: false,
  });

  const server1 = await new Promise<import('node:http').Server>((resolve) => {
    const s = apiReplica1.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const server2 = await new Promise<import('node:http').Server>((resolve) => {
    const s = apiReplica2.app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const baseUrl1 = `http://127.0.0.1:${(server1.address() as AddressInfo).port}`;
    const baseUrl2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}`;
    // Pause seeded jobs so the scheduler tick deterministically claims only our newly created job
    await sharedHandle.executeRaw("UPDATE jobs SET status = 'PAUSED', next_run_at = NULL");

    // 1. Authenticate on API replica 1
    const loginRes = await fetch(`${baseUrl1}/api/v1/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'platform_admin' }),
    });
    assert.equal(loginRes.status, 200);
    const {
      data: { sessionToken },
    } = (await loginRes.json()) as { data: { sessionToken: string } };

    // 2. Verify session created on API replica 1 is accepted by API replica 2 (no local session state)
    const meReplica2 = await fetch(`${baseUrl2}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    assert.equal(meReplica2.status, 200, 'Session minted on API replica 1 must be valid on API replica 2');

    // 3. Create a scheduled job via API replica 1
    const createRes = await fetch(`${baseUrl1}/api/v1/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        name: 'HA Cross-Replica Shared Job',
        runtime: 'bash',
        cronExpression: '* * * * *',
        timezone: 'UTC',
        status: 'ACTIVE',
        misfirePolicy: 'RUN_ONCE',
        scriptBody: '#!/usr/bin/env bash\necho "ha-shared-pg18-ok"',
      }),
    });
    assert.equal(createRes.status, 201);
    const {
      data: { id: jobId },
    } = (await createRes.json()) as { data: { id: string } };

    // 4. Separate Scheduler replica must see the job immediately
    const seenByScheduler = await schedulerReplica.store.repos.jobs.getJobById(jobId);
    assert.ok(seenByScheduler, 'Scheduler replica must immediately see job created by API replica');

    // 5. Trigger a deterministic scheduler tick past next_run_at on the Scheduler replica
    const futureTick = new Date(Date.now() + 120_000);
    await schedulerReplica.scheduler.tick(futureTick);

    // 6. Wait for the run triggered by Scheduler replica to complete and verify API replica 2 sees it
    let observedRun: { id: string; status: string; trigger: string } | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const runsRes = await fetch(`${baseUrl2}/api/v1/runs?jobId=${encodeURIComponent(jobId)}`, {
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      assert.equal(runsRes.status, 200);
      const runsBody = (await runsRes.json()) as {
        data: Array<{ id: string; status: string; trigger: string }>;
      };
      if (runsBody.data.length > 0 && runsBody.data[0].status === 'SUCCESS') {
        observedRun = runsBody.data[0];
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    assert.ok(observedRun, 'API replica 2 must observe the SUCCESS run executed by the Scheduler replica');
    assert.equal(observedRun.status, 'SUCCESS');
    assert.equal(observedRun.trigger, 'CRON');

    // 7. Verify the audit chain across all three replicas remains cryptographically valid
    const verifyRes = await fetch(`${baseUrl2}/api/v1/audit/verify`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as { data: { valid: boolean } };
    assert.equal(verifyBody.data.valid, true, 'Unified PostgreSQL 18 audit chain must remain valid across replicas');
  } finally {
    await Promise.all([
      new Promise<void>((resolve) => server1.close(() => resolve())),
      new Promise<void>((resolve) => server2.close(() => resolve())),
    ]);
    await apiReplica1.close();
    await apiReplica2.close();
    await schedulerReplica.close();
    await sharedHandle.close();
  }
});
