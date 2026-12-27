import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { countMissedCronRuns, getHolidaysForYear, previewCronSchedule } from '../server/cron.js';
import { createPlatform, type PlatformContext } from '../server/platform.js';

let platform: PlatformContext;
let server: http.Server;
let baseUrl = '';
let tmpDir = '';
let adminToken = '';

async function api<T = unknown>(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; body: { success: boolean; data: T; error: { code: string; message: string } | null } }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const body = (await res.json()) as { success: boolean; data: T; error: { code: string; message: string } | null };
  return { status: res.status, body };
}

describe('Schedule Policies: Holidays, Blackout Windows & Misfire Engine', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-sched-test-'));
    platform = await createPlatform({
      memory: true,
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
    await platform.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. IT/EU/US holiday calendars skip national holidays including dynamic Easter Monday (Pasquetta)', () => {
    // 2026 Easter Sunday is April 5, Easter Monday (Pasquetta) is April 6
    const itHolidays2026 = getHolidaysForYear('IT', 2026);
    assert.ok(itHolidays2026.has('2026-04-06'), 'IT calendar must include Pasquetta 2026-04-06');
    assert.ok(itHolidays2026.has('2026-12-25'), 'IT calendar must include Natale 2026-12-25');
    assert.ok(itHolidays2026.has('2026-12-26'), 'IT calendar must include Santo Stefano 2026-12-26');

    const euHolidays2026 = getHolidaysForYear('EU', 2026);
    assert.ok(euHolidays2026.has('2026-04-03'), 'EU calendar must include Good Friday 2026-04-03');
    assert.ok(euHolidays2026.has('2026-04-06'), 'EU calendar must include Easter Monday 2026-04-06');

    const usHolidays2026 = getHolidaysForYear('US', 2026);
    assert.ok(usHolidays2026.has('2026-07-04'), 'US calendar must include Independence Day');
    assert.ok(usHolidays2026.has('2026-11-26'), 'US calendar must include Thanksgiving 2026-11-26');

    // Daily at 09:00 UTC starting right before Christmas 2026 with IT holidays
    const fromChristmasEve = new Date('2026-12-24T10:00:00Z');
    const preview = previewCronSchedule('0 9 * * *', 3, 'UTC', fromChristmasEve, {
      holidayCalendar: 'IT',
      blackoutWindows: [],
    });

    // Dec 25 and Dec 26 are IT holidays -> next valid runs must be Dec 27, 28, 29
    assert.equal(preview.nextRuns.length, 3);
    assert.equal(preview.nextRuns[0], '2026-12-27T09:00:00.000Z');
    assert.equal(preview.nextRuns[1], '2026-12-28T09:00:00.000Z');
    assert.equal(preview.skippedSamples.length, 2);
    assert.ok(preview.skippedSamples[0].timestamp.startsWith('2026-12-25'));
    assert.ok(preview.skippedSamples[1].timestamp.startsWith('2026-12-26'));
  });

  it('2. Custom blackout windows skip date, date_range, overnight daily_window, and weekdays', () => {
    // Hourly job starting 2026-08-09T21:30:00Z with:
    // - overnight maintenance window 23:00-02:00
    // - date_range 2026-08-10 to 2026-08-11
    const from = new Date('2026-08-09T21:30:00Z');
    const preview = previewCronSchedule('0 * * * *', 3, 'UTC', from, {
      holidayCalendar: 'none',
      blackoutWindows: [
        { id: 'bw1', label: 'Night freeze', type: 'daily_window', startTime: '23:00', endTime: '02:00' },
        { id: 'bw2', label: 'August shutdown', type: 'date_range', startDate: '2026-08-10', endDate: '2026-08-11' },
      ],
    });

    // 22:00 on Aug 9 is valid; 23:00 skipped (overnight [23:00, 02:00)); all of Aug 10-11 skipped (date_range);
    // Aug 12 00:00 and 01:00 skipped (overnight window) -> resumes cleanly at Aug 12 02:00!
    assert.equal(preview.nextRuns[0], '2026-08-09T22:00:00.000Z');
    assert.equal(preview.nextRuns[1], '2026-08-12T02:00:00.000Z');
    assert.equal(preview.nextRuns[2], '2026-08-12T03:00:00.000Z');
    assert.ok(preview.skippedSamples.length >= 1);

    // Single-date blackout + weekday blackout (exclude Sat=6, Sun=0, plus Mon 2026-05-04)
    const wdPreview = previewCronSchedule('0 10 * * *', 2, 'UTC', new Date('2026-05-01T12:00:00Z'), {
      holidayCalendar: 'none',
      blackoutWindows: [
        { id: 'bw3', label: 'Weekends', type: 'weekdays', weekdays: [0, 6] },
        { id: 'bw4', label: 'Company day', type: 'date', date: '2026-05-04' },
      ],
    });
    // May 2 (Sat), May 3 (Sun), and May 4 (single date) skipped -> Tuesday May 5 & Wednesday May 6
    assert.equal(wdPreview.nextRuns[0], '2026-05-05T10:00:00.000Z');
    assert.equal(wdPreview.nextRuns[1], '2026-05-06T10:00:00.000Z');
  });

  it('3. API round-trip persists & clones misfirePolicy, holidayCalendar, blackoutWindows, and returns preview skippedSamples', async () => {
    const createRes = await api<{
      id: string;
      misfirePolicy: string;
      misfireGraceSec: number;
      holidayCalendar: string;
      blackoutWindows: Array<{ id: string; label: string; type: string }>;
    }>('/api/v1/jobs', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Holiday Aware Job',
        description: 'Skips Italian holidays and night window',
        runtime: 'bash',
        cronExpression: '0 9 * * *',
        timezone: 'Europe/Rome',
        misfirePolicy: 'RUN_ONCE',
        misfireGraceSec: 120,
        holidayCalendar: 'IT',
        blackoutWindows: [
          { id: 'bw-night', label: 'Night Maint', type: 'daily_window', startTime: '01:00', endTime: '04:00' },
        ],
        scriptBody: 'echo ok',
      },
    });
    const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    assert.equal(createRes.status, 201);
    assert.match(createRes.body.data.id, uuidV4Re, 'Created job ID must be a valid RFC 4122 UUID v4');
    assert.equal(createRes.body.data.misfirePolicy, 'RUN_ONCE');
    assert.equal(createRes.body.data.misfireGraceSec, 120);
    assert.equal(createRes.body.data.holidayCalendar, 'IT');
    assert.equal(createRes.body.data.blackoutWindows.length, 1);

    // Clone must preserve all schedule policies and generate a new distinct UUID v4
    const cloneRes = await api<{
      id: string;
      misfirePolicy: string;
      misfireGraceSec: number;
      holidayCalendar: string;
      blackoutWindows: Array<{ id: string; label: string }>;
    }>(`/api/v1/jobs/${createRes.body.data.id}/clone`, {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(cloneRes.status, 201);
    assert.match(cloneRes.body.data.id, uuidV4Re, 'Cloned job ID must be a valid RFC 4122 UUID v4');
    assert.notEqual(cloneRes.body.data.id, createRes.body.data.id);
    assert.equal(cloneRes.body.data.misfirePolicy, 'RUN_ONCE');
    assert.equal(cloneRes.body.data.misfireGraceSec, 120);
    assert.equal(cloneRes.body.data.holidayCalendar, 'IT');
    assert.equal(cloneRes.body.data.blackoutWindows.length, 1);

    // Update policy via PUT
    const updateRes = await api<{ misfirePolicy: string; holidayCalendar: string }>(
      `/api/v1/jobs/${createRes.body.data.id}`,
      {
        method: 'PUT',
        token: adminToken,
        body: { misfirePolicy: 'CATCH_UP', holidayCalendar: 'EU' },
      }
    );
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.data.misfirePolicy, 'CATCH_UP');
    assert.equal(updateRes.body.data.holidayCalendar, 'EU');

    // Preview endpoint with blackout window blocking all weekends
    const previewRes = await api<{
      valid: boolean;
      nextRuns: string[];
      skippedSamples: Array<{ timestamp: string; reasonIt: string; reasonEn: string }>;
    }>('/api/v1/cron/preview', {
      method: 'POST',
      token: adminToken,
      body: {
        expression: '*/15 * * * *',
        timezone: 'UTC',
        count: 3,
        holidayCalendar: 'none',
        blackoutWindows: [
          { id: 'bw-day', label: 'Daily window', type: 'daily_window', startTime: '00:00', endTime: '23:30' },
        ],
      },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.body.data.valid, true);
    assert.equal(previewRes.body.data.nextRuns.length, 3);
    assert.ok(previewRes.body.data.skippedSamples.length > 0);
  });

  it('4. CronScheduler enforces SKIP, RUN_ONCE, and CATCH_UP misfire policies with audit events', async () => {
    // Pause all seeded jobs so our synthetic scheduler tick only evaluates our 3 test jobs
    await platform.store.handle.executeRaw("UPDATE jobs SET status = 'PAUSED', next_run_at = NULL");

    const makeJob = async (name: string, misfirePolicy: 'SKIP' | 'RUN_ONCE' | 'CATCH_UP') => {
      const res = await api<{ id: string }>('/api/v1/jobs', {
        method: 'POST',
        token: adminToken,
        body: {
          name,
          description: `Misfire test ${misfirePolicy}`,
          runtime: 'bash',
          cronExpression: '*/5 * * * *',
          timezone: 'UTC',
          concurrencyPolicy: 'ALLOW',
          misfirePolicy,
          misfireGraceSec: 60,
          holidayCalendar: 'none',
          blackoutWindows: [],
          scriptBody: 'echo "misfire=$CRONFORGE_MISFIRE_POLICY"',
        },
      });
      assert.equal(res.status, 201);
      return res.body.data.id;
    };

    const skipJobId = await makeJob('Misfire Skip Job', 'SKIP');
    const onceJobId = await makeJob('Misfire RunOnce Job', 'RUN_ONCE');
    const catchUpJobId = await makeJob('Misfire CatchUp Job', 'CATCH_UP');

    // Simulate downtime of 32 minutes (6 missed 5-minute slots: 10:00, 10:05, 10:10, 10:15, 10:20, 10:25, 10:30)
    const scheduledIso = '2026-06-15T10:00:00.000Z';
    const nowDate = new Date('2026-06-15T10:32:00.000Z');

    // Verify countMissedCronRuns caps at 5
    const missed = countMissedCronRuns('*/5 * * * *', scheduledIso, nowDate, 'UTC', undefined, 5);
    assert.equal(missed.length, 5);

    await platform.store.handle.executeRaw(
      'UPDATE jobs SET next_run_at = $1::timestamptz WHERE id IN ($2, $3, $4)',
      [scheduledIso, skipJobId, onceJobId, catchUpJobId]
    );

    // Run a single deterministic scheduler tick at nowDate
    await platform.scheduler.tick(nowDate);

    // Wait briefly for spawned echo runs to persist
    await new Promise((r) => setTimeout(r, 400));

    const countRuns = async (jobId: string) => {
      const res = await platform.store.handle.executeRaw('SELECT COUNT(*)::int AS c FROM job_runs WHERE job_id = $1', [
        jobId,
      ]);
      return Number(res.rows[0]?.c ?? 0);
    };

    const auditActions = async (jobId: string) => {
      const res = await platform.store.handle.executeRaw(
        'SELECT action FROM audit_logs WHERE resource_id = $1 ORDER BY id ASC',
        [jobId]
      );
      return res.rows.map((r) => String(r.action));
    };

    assert.equal(await countRuns(skipJobId), 0, 'SKIP policy must not execute missed run');
    assert.ok((await auditActions(skipJobId)).includes('SCHEDULER_MISFIRE_SKIPPED'));

    assert.equal(await countRuns(onceJobId), 1, 'RUN_ONCE policy must execute exactly 1 recovery run');
    assert.ok((await auditActions(onceJobId)).includes('SCHEDULER_MISFIRE_RUN_ONCE'));

    assert.equal(await countRuns(catchUpJobId), 5, 'CATCH_UP policy must replay missed runs capped at 5');
    assert.ok((await auditActions(catchUpJobId)).includes('SCHEDULER_MISFIRE_CATCH_UP'));
  });
});
