import crypto from 'node:crypto';
import type { Express } from 'express';
import {
  getNextCronRuns,
  isValidTimezone,
  previewCronSchedule,
  validateCronExpression,
} from '../cron.js';
import { sha256Hex } from '../crypto.js';
import type { ControlPlaneDb } from '../db.js';
import { eventBus } from '../eventBus.js';
import { type JobExecutor, mapJobRow, mapRunRow } from '../executor.js';
import type { GarageStorageService } from '../garageStorage.js';
import type { RunLogBatcher } from '../logBatcher.js';
import { validateNativeConnectorConfig } from '../nativeConnectors.js';
import { validateContainerImageName } from '../security.js';
import type { ContainerNetworkMode, IsolationMode, JobRuntime } from '../types.js';
import {
  cronPreviewSchema,
  dlqBulkReplaySchema,
  dlqReplaySchema,
  jobCreateSchema,
  jobRollbackSchema,
  jobRunTriggerSchema,
  jobUpdateSchema,
  schedulerStateSchema,
  validateWithZod,
  routeParam,
} from '../validation.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || `job-${crypto.randomBytes(3).toString('hex')}`
  );
}

export function registerJobsRunsAndDlqRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    executor: JobExecutor;
    garage: GarageStorageService;
    logBatcher: RunLogBatcher;
  },
  h: RouteHelpers
): void {
  const { store, executor, garage, logBatcher } = deps;

  // ==================== DASHBOARD & LIVE EVENTS ====================
  app.get('/api/v1/dashboard/summary', h.authenticate, h.requirePermission('jobs:read'), (req, res) => {
    const activeJobs = (
      store.db.prepare(`SELECT COUNT(*) as c FROM jobs WHERE status IN ('ACTIVE', 'RUNNING')`).get() as { c: number }
    ).c;
    const totalJobs = (store.db.prepare('SELECT COUNT(*) as c FROM jobs').get() as { c: number }).c;
    const runningNow = (store.db.prepare(`SELECT COUNT(*) as c FROM job_runs WHERE status = 'RUNNING'`).get() as { c: number }).c;
    const openDlq = (store.db.prepare('SELECT COUNT(*) as c FROM job_dlq WHERE replayed = 0').get() as { c: number }).c;

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const runs24h = store.db
      .prepare('SELECT status, duration_ms, started_at FROM job_runs WHERE started_at >= ? ORDER BY started_at DESC')
      .all(since24h) as Array<{ status: string; duration_ms: number | null; started_at: string }>;

    const completed24h = runs24h.filter((r) => r.status !== 'RUNNING' && r.status !== 'QUEUED');
    const succeeded24h = completed24h.filter((r) => r.status === 'SUCCESS').length;
    const successRate24h = completed24h.length > 0 ? Number(((succeeded24h / completed24h.length) * 100).toFixed(1)) : 100;

    const recentRuns = store.db
      .prepare(
        `SELECT r.*, j.name as job_name, j.runtime as job_runtime
         FROM job_runs r JOIN jobs j ON j.id = r.job_id
         ORDER BY r.started_at DESC LIMIT 12`
      )
      .all() as Array<Record<string, unknown>>;

    const upcomingJobs = store.db
      .prepare(
        `SELECT * FROM jobs
         WHERE status != 'PAUSED' AND next_run_at IS NOT NULL
         ORDER BY next_run_at ASC LIMIT 8`
      )
      .all() as Array<Record<string, unknown>>;

    const liveRuns = store.db
      .prepare(
        `SELECT r.*, j.name as job_name, j.runtime as job_runtime
         FROM job_runs r JOIN jobs j ON j.id = r.job_id
         WHERE r.status IN ('RUNNING', 'QUEUED')
         ORDER BY r.started_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    const schedulerCfg = store.getSetting<{ enabled: boolean; pollIntervalSec: number }>('scheduler', {
      enabled: true,
      pollIntervalSec: 10,
    });

    h.sendOk(req, res, {
      kpis: {
        activeJobs,
        totalJobs,
        successRate24h,
        totalRuns24h: runs24h.length,
        runningNow,
        openFailures: openDlq,
      },
      schedulerEnabled: schedulerCfg.enabled,
      recentRuns: recentRuns.map(mapRunRow),
      upcomingJobs: upcomingJobs.map(mapJobRow),
      liveRuns: liveRuns.map(mapRunRow),
    });
  });

  app.get('/api/v1/events/stream', h.authenticate, h.requirePermission('runs:read'), (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    const offStatus = eventBus.onAnyStatus((ev) => {
      res.write(`event: run_status\ndata: ${JSON.stringify(ev)}\n\n`);
    });
    const ping = setInterval(() => {
      res.write(': ping\n\n');
    }, 20_000);
    req.on('close', () => {
      clearInterval(ping);
      offStatus();
    });
  });

  // ==================== JOBS & VERSIONING ====================
  app.get('/api/v1/jobs', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    try {
      const q = String(req.query.q ?? req.query.search ?? '').trim();
      const status = String(req.query.status ?? '').trim();
      const runtime = String(req.query.runtime ?? '').trim();
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const requestedSize = req.query.pageSize ?? req.query.limit;
      const pageSize = requestedSize ? Math.min(200, Math.max(1, Number(requestedSize) || 50)) : 200;

      const paged = await store.repository.queryJobsPaginated({
        search: q || undefined,
        status: status && status !== 'ALL' ? status : undefined,
        runtime: runtime && runtime !== 'ALL' ? runtime : undefined,
        page,
        pageSize,
      });
      const jobs = paged.items.map(mapJobRow);
      h.sendOk(req, res, jobs, {
        page: paged.page,
        pageSize: paged.pageSize,
        total: paged.total,
        totalPages: paged.totalPages,
      });
    } catch (err) {
      h.sendErr(req, res, 500, 'JOBS_QUERY_FAILED', err instanceof Error ? err.message : 'Failed to query jobs');
    }
  });

  app.post('/api/v1/jobs', h.authenticate, h.requirePermission('jobs:write'), (req, res) => {
    const parsed = validateWithZod(jobCreateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const body = parsed.data;
    const name = body.name;
    const runtime = body.runtime as JobRuntime;
    const cronExpression = body.cronExpression;
    const timezone = body.timezone;
    const scriptBody = body.scriptBody;

    const cronCheck = validateCronExpression(cronExpression);
    if (!cronCheck.valid) {
      h.sendErr(req, res, 400, 'INVALID_CRON', cronCheck.error ?? 'Invalid cron expression');
      return;
    }
    if (!isValidTimezone(timezone)) {
      h.sendErr(req, res, 400, 'INVALID_TIMEZONE', `Unsupported timezone: ${timezone}`);
      return;
    }
    if (!scriptBody.trim() && runtime !== 'http') {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', 'Script body cannot be empty');
      return;
    }
    const nativeCheck = validateNativeConnectorConfig(runtime, scriptBody);
    if (!nativeCheck.valid) {
      h.sendErr(req, res, 400, 'INVALID_CONNECTOR_CONFIG', nativeCheck.error ?? 'Invalid native connector configuration');
      return;
    }

    const isolationMode: IsolationMode = body.isolationMode;
    let containerImage: string | null = null;
    if (body.containerImage && body.containerImage.trim()) {
      try {
        containerImage = validateContainerImageName(body.containerImage);
      } catch (err) {
        h.sendErr(req, res, 400, 'INVALID_CONTAINER_IMAGE', err instanceof Error ? err.message : 'Invalid container image');
        return;
      }
    }
    const memoryLimitMb = body.memoryLimitMb;
    const cpuLimit = body.cpuLimit;
    const networkMode: ContainerNetworkMode = body.networkMode;
    const rawMountIds = body.allowedMountIds ?? [];
    const allowedMountIds = executor.resolveAllowedMounts(rawMountIds).map((m) => m.id);
    const targetAgentTag =
      body.targetAgentTag && body.targetAgentTag.trim()
        ? body.targetAgentTag.trim().toLowerCase().slice(0, 64)
        : null;

    const id = crypto.randomUUID();
    const baseSlug = slugify(body.slug || name);
    const slugExists = store.db.prepare('SELECT 1 FROM jobs WHERE slug = ?').get(baseSlug);
    const slug = slugExists ? `${baseSlug}-${crypto.randomBytes(2).toString('hex')}` : baseSlug;
    const now = new Date().toISOString();
    const status = body.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
    const misfirePolicy = body.misfirePolicy;
    const misfireGraceSec = body.misfireGraceSec;
    const holidayCalendar = body.holidayCalendar;
    const blackoutWindows = body.blackoutWindows ?? [];
    const nextRunAt =
      status === 'ACTIVE'
        ? (getNextCronRuns(cronExpression, 1, timezone, new Date(), { holidayCalendar, blackoutWindows })[0] ?? null)
        : null;
    const tags = body.tags ?? [];
    const secretKeys = body.secretKeys ?? [];
    const timeoutSeconds = body.timeoutSeconds;
    const maxRetries = body.maxRetries;
    const retryBackoffSec = body.retryBackoffSec;
    const concurrencyPolicy = body.concurrencyPolicy;
    const expectedExitCode = body.expectedExitCode;

    store.db
      .prepare(
        `INSERT INTO jobs (
          id, name, slug, description, tags_json, runtime, status, cron_expression, timezone, working_dir,
          timeout_seconds, max_retries, retry_backoff_sec, concurrency_policy, misfire_policy, misfire_grace_sec,
          holiday_calendar, blackout_windows_json, expected_exit_code,
          secret_keys_json, isolation_mode, container_image, memory_limit_mb, cpu_limit, network_mode,
          allowed_mount_ids_json, target_agent_tag, current_version, script_body, http_url, http_method, http_headers_json,
          next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        name,
        slug,
        String(body.description ?? ''),
        JSON.stringify(tags),
        runtime,
        status,
        cronExpression,
        timezone,
        body.workingDir ? String(body.workingDir) : null,
        timeoutSeconds,
        maxRetries,
        retryBackoffSec,
        concurrencyPolicy,
        misfirePolicy,
        misfireGraceSec,
        holidayCalendar,
        JSON.stringify(blackoutWindows),
        expectedExitCode,
        JSON.stringify(secretKeys),
        isolationMode,
        containerImage,
        memoryLimitMb,
        cpuLimit,
        networkMode,
        JSON.stringify(allowedMountIds),
        targetAgentTag,
        scriptBody,
        body.httpUrl ? String(body.httpUrl) : null,
        body.httpMethod ? String(body.httpMethod) : null,
        JSON.stringify(body.httpHeaders ?? {}),
        nextRunAt,
        now,
        now
      );

    store.db
      .prepare(
        `INSERT INTO job_versions (id, job_id, version, script_body, script_sha256, change_note, created_by, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
      )
      .run(
        `ver_${crypto.randomBytes(6).toString('hex')}`,
        id,
        scriptBody,
        sha256Hex(scriptBody),
        String(body.changeNote ?? 'Initial version'),
        req.actor!.email,
        now
      );

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_CREATED',
      resourceType: 'job',
      resourceId: id,
      details: { name, runtime, cronExpression },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, executor.getJobById(id), undefined, 201);
  });

  app.put('/api/v1/jobs/:jobId', h.authenticate, h.requirePermission('jobs:write'), (req, res) => {
    const existing = executor.getJobById(routeParam(req, 'jobId'));
    if (!existing) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }

    const parsed = validateWithZod(jobUpdateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const body = parsed.data;
    const name = body.name !== undefined ? body.name : existing.name;
    const runtime = (body.runtime !== undefined ? body.runtime : existing.runtime) as JobRuntime;
    const cronExpression = body.cronExpression !== undefined ? body.cronExpression : existing.cronExpression;
    const timezone = body.timezone !== undefined ? body.timezone : existing.timezone;
    const scriptBody = body.scriptBody !== undefined ? body.scriptBody : existing.scriptBody;

    const cronCheck = validateCronExpression(cronExpression);
    if (!cronCheck.valid) {
      h.sendErr(req, res, 400, 'INVALID_CRON', cronCheck.error ?? 'Invalid cron expression');
      return;
    }
    if (!isValidTimezone(timezone)) {
      h.sendErr(req, res, 400, 'INVALID_TIMEZONE', `Unsupported timezone: ${timezone}`);
      return;
    }

    const nativeCheck = validateNativeConnectorConfig(runtime, scriptBody);
    if (!nativeCheck.valid) {
      h.sendErr(req, res, 400, 'INVALID_CONNECTOR_CONFIG', nativeCheck.error ?? 'Invalid native connector configuration');
      return;
    }

    const isolationMode: IsolationMode =
      body.isolationMode !== undefined ? (body.isolationMode === 'docker' ? 'docker' : 'local') : existing.isolationMode;
    let containerImage = existing.containerImage;
    if (body.containerImage !== undefined) {
      if (body.containerImage && String(body.containerImage).trim()) {
        try {
          containerImage = validateContainerImageName(String(body.containerImage));
        } catch (err) {
          h.sendErr(req, res, 400, 'INVALID_CONTAINER_IMAGE', err instanceof Error ? err.message : 'Invalid container image');
          return;
        }
      } else {
        containerImage = null;
      }
    }
    const memoryLimitMb = Math.min(16384, Math.max(64, Number(body.memoryLimitMb ?? existing.memoryLimitMb)));
    const cpuLimit = Math.min(16, Math.max(0.1, Number(body.cpuLimit ?? existing.cpuLimit)));
    const networkMode: ContainerNetworkMode =
      body.networkMode !== undefined ? (body.networkMode === 'bridge' ? 'bridge' : 'none') : existing.networkMode;
    const allowedMountIds = Array.isArray(body.allowedMountIds)
      ? executor.resolveAllowedMounts(body.allowedMountIds.map(String)).map((m) => m.id)
      : existing.allowedMountIds;
    const targetAgentTag =
      body.targetAgentTag !== undefined
        ? body.targetAgentTag && String(body.targetAgentTag).trim()
          ? String(body.targetAgentTag).trim().toLowerCase().slice(0, 64)
          : null
        : existing.targetAgentTag;

    const now = new Date().toISOString();
    const scriptChanged = scriptBody !== existing.scriptBody;
    const nextVersion = scriptChanged ? existing.currentVersion + 1 : existing.currentVersion;
    const status = body.status !== undefined ? String(body.status) : existing.status;
    const misfirePolicy = body.misfirePolicy ?? existing.misfirePolicy;
    const misfireGraceSec = Math.min(86400, Math.max(15, Number(body.misfireGraceSec ?? existing.misfireGraceSec)));
    const holidayCalendar = body.holidayCalendar ?? existing.holidayCalendar;
    const blackoutWindows = body.blackoutWindows !== undefined ? body.blackoutWindows : existing.blackoutWindows;
    const nextRunAt =
      status === 'PAUSED'
        ? null
        : (getNextCronRuns(cronExpression, 1, timezone, new Date(), { holidayCalendar, blackoutWindows })[0] ?? null);

    store.db
      .prepare(
        `UPDATE jobs SET
          name = ?, description = ?, tags_json = ?, runtime = ?, status = ?, cron_expression = ?,
          timezone = ?, working_dir = ?, timeout_seconds = ?, max_retries = ?, retry_backoff_sec = ?,
          concurrency_policy = ?, misfire_policy = ?, misfire_grace_sec = ?, holiday_calendar = ?, blackout_windows_json = ?,
          expected_exit_code = ?, secret_keys_json = ?,
          isolation_mode = ?, container_image = ?, memory_limit_mb = ?, cpu_limit = ?, network_mode = ?,
          allowed_mount_ids_json = ?, target_agent_tag = ?,
          current_version = ?, script_body = ?, http_url = ?, http_method = ?, http_headers_json = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        name,
        body.description !== undefined ? String(body.description) : existing.description,
        JSON.stringify(Array.isArray(body.tags) ? body.tags.map(String) : existing.tags),
        runtime,
        status,
        cronExpression,
        timezone,
        body.workingDir !== undefined ? (body.workingDir ? String(body.workingDir) : null) : existing.workingDir,
        Math.min(3600, Math.max(1, Number(body.timeoutSeconds ?? existing.timeoutSeconds))),
        Math.min(10, Math.max(0, Number(body.maxRetries ?? existing.maxRetries))),
        Math.min(300, Math.max(1, Number(body.retryBackoffSec ?? existing.retryBackoffSec))),
        body.concurrencyPolicy ?? existing.concurrencyPolicy,
        misfirePolicy,
        misfireGraceSec,
        holidayCalendar,
        JSON.stringify(blackoutWindows),
        body.expectedExitCode !== undefined ? Number(body.expectedExitCode) : existing.expectedExitCode,
        JSON.stringify(Array.isArray(body.secretKeys) ? body.secretKeys.map(String) : existing.secretKeys),
        isolationMode,
        containerImage,
        memoryLimitMb,
        cpuLimit,
        networkMode,
        JSON.stringify(allowedMountIds),
        targetAgentTag,
        nextVersion,
        scriptBody,
        body.httpUrl !== undefined ? (body.httpUrl ? String(body.httpUrl) : null) : existing.httpUrl ?? null,
        body.httpMethod !== undefined ? (body.httpMethod ? String(body.httpMethod) : null) : existing.httpMethod ?? null,
        JSON.stringify(body.httpHeaders ?? existing.httpHeaders ?? {}),
        nextRunAt,
        now,
        existing.id
      );

    if (scriptChanged) {
      store.db
        .prepare(
          `INSERT INTO job_versions (id, job_id, version, script_body, script_sha256, change_note, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          `ver_${crypto.randomBytes(6).toString('hex')}`,
          existing.id,
          nextVersion,
          scriptBody,
          sha256Hex(scriptBody),
          String(body.changeNote ?? `Updated to v${nextVersion}`),
          req.actor!.email,
          now
        );
    }

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_UPDATED',
      resourceType: 'job',
      resourceId: existing.id,
      details: { version: nextVersion, scriptChanged, status },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, executor.getJobById(existing.id));
  });

  app.post('/api/v1/jobs/:jobId/toggle', h.authenticate, h.requirePermission('jobs:write'), (req, res) => {
    const job = executor.getJobById(routeParam(req, 'jobId'));
    if (!job) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    const nextStatus = job.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED';
    const nextRunAt =
      nextStatus === 'ACTIVE'
        ? (getNextCronRuns(job.cronExpression, 1, job.timezone, new Date(), {
            holidayCalendar: job.holidayCalendar,
            blackoutWindows: job.blackoutWindows,
          })[0] ?? null)
        : null;
    const now = new Date().toISOString();
    store.db
      .prepare('UPDATE jobs SET status = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
      .run(nextStatus, nextRunAt, now, job.id);

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: nextStatus === 'PAUSED' ? 'JOB_PAUSED' : 'JOB_RESUMED',
      resourceType: 'job',
      resourceId: job.id,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, executor.getJobById(job.id));
  });

  app.post('/api/v1/jobs/:jobId/clone', h.authenticate, h.requirePermission('jobs:write'), (req, res) => {
    const source = executor.getJobById(routeParam(req, 'jobId'));
    if (!source) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const newName = `${source.name} (Copy)`;
    const slug = `${slugify(source.slug)}-copy-${crypto.randomBytes(2).toString('hex')}`;

    store.db
      .prepare(
        `INSERT INTO jobs (
          id, name, slug, description, tags_json, runtime, status, cron_expression, timezone, working_dir,
          timeout_seconds, max_retries, retry_backoff_sec, concurrency_policy, misfire_policy, misfire_grace_sec,
          holiday_calendar, blackout_windows_json, expected_exit_code,
          secret_keys_json, isolation_mode, container_image, memory_limit_mb, cpu_limit, network_mode,
          allowed_mount_ids_json, target_agent_tag, current_version, script_body, http_url, http_method, http_headers_json,
          next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'PAUSED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        id,
        newName,
        slug,
        source.description,
        JSON.stringify(source.tags),
        source.runtime,
        source.cronExpression,
        source.timezone,
        source.workingDir,
        source.timeoutSeconds,
        source.maxRetries,
        source.retryBackoffSec,
        source.concurrencyPolicy,
        source.misfirePolicy,
        source.misfireGraceSec,
        source.holidayCalendar,
        JSON.stringify(source.blackoutWindows),
        source.expectedExitCode,
        JSON.stringify(source.secretKeys),
        source.isolationMode,
        source.containerImage,
        source.memoryLimitMb,
        source.cpuLimit,
        source.networkMode,
        JSON.stringify(source.allowedMountIds),
        source.targetAgentTag,
        source.scriptBody,
        source.httpUrl ?? null,
        source.httpMethod ?? null,
        JSON.stringify(source.httpHeaders ?? {}),
        now,
        now
      );

    store.db
      .prepare(
        `INSERT INTO job_versions (id, job_id, version, script_body, script_sha256, change_note, created_by, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
      )
      .run(
        `ver_${crypto.randomBytes(6).toString('hex')}`,
        id,
        source.scriptBody,
        sha256Hex(source.scriptBody),
        `Cloned from ${source.slug} v${source.currentVersion}`,
        req.actor!.email,
        now
      );

    h.sendOk(req, res, executor.getJobById(id), undefined, 201);
  });

  app.delete('/api/v1/jobs/:jobId', h.authenticate, h.requirePermission('jobs:delete'), (req, res) => {
    const job = executor.getJobById(routeParam(req, 'jobId'));
    if (!job) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    store.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_DELETED',
      resourceType: 'job',
      resourceId: job.id,
      details: { name: job.name },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true, id: job.id });
  });

  app.get('/api/v1/jobs/:jobId/versions', h.authenticate, h.requirePermission('jobs:read'), (req, res) => {
    const rows = store.db
      .prepare('SELECT * FROM job_versions WHERE job_id = ? ORDER BY version DESC')
      .all(routeParam(req, 'jobId')) as Array<Record<string, unknown>>;
    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: String(r.id),
        jobId: String(r.job_id),
        version: Number(r.version),
        scriptBody: String(r.script_body),
        scriptSha256: String(r.script_sha256),
        changeNote: String(r.change_note),
        createdBy: String(r.created_by),
        createdAt: String(r.created_at),
      }))
    );
  });

  app.post('/api/v1/jobs/:jobId/rollback', h.authenticate, h.requirePermission('jobs:write'), (req, res) => {
    const parsed = validateWithZod(jobRollbackSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const targetVersion = parsed.data.version;
    const job = executor.getJobById(routeParam(req, 'jobId'));
    if (!job) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    const ver = store.db
      .prepare('SELECT script_body FROM job_versions WHERE job_id = ? AND version = ?')
      .get(job.id, targetVersion) as { script_body: string } | undefined;
    if (!ver) {
      h.sendErr(req, res, 404, 'VERSION_NOT_FOUND', `Version v${targetVersion} not found`);
      return;
    }
    const newVersion = job.currentVersion + 1;
    const now = new Date().toISOString();
    store.db
      .prepare('UPDATE jobs SET script_body = ?, current_version = ?, updated_at = ? WHERE id = ?')
      .run(ver.script_body, newVersion, now, job.id);
    store.db
      .prepare(
        `INSERT INTO job_versions (id, job_id, version, script_body, script_sha256, change_note, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `ver_${crypto.randomBytes(6).toString('hex')}`,
        job.id,
        newVersion,
        ver.script_body,
        sha256Hex(ver.script_body),
        `Rollback to v${targetVersion}`,
        req.actor!.email,
        now
      );

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_ROLLBACK',
      resourceType: 'job',
      resourceId: job.id,
      details: { fromVersion: job.currentVersion, restoredFrom: targetVersion, newVersion },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, executor.getJobById(job.id));
  });

  app.post('/api/v1/jobs/:jobId/run', h.authenticate, h.requirePermission('jobs:run'), async (req, res) => {
    const parsed = validateWithZod(jobRunTriggerSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    try {
      const trigger = req.actor!.type === 'api_key' ? 'API' : 'MANUAL';
      const run = await executor.triggerJob(routeParam(req, 'jobId'), {
        trigger,
        dryRun: Boolean(parsed.data.dryRun),
        envOverrides: parsed.data.envOverrides ?? {},
        workflowRunId: parsed.data.workflowRunId,
        correlationId: parsed.data.correlationId,
        traceId: req.traceContext?.traceId,
        parentSpanId: req.traceContext?.spanId,
        actorEmail: req.actor!.email,
      });
      store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: run.dryRun ? 'JOB_DRY_RUN' : 'JOB_TRIGGERED',
        resourceType: 'job_run',
        resourceId: run.id,
        details: { jobId: run.jobId, trigger, traceId: run.traceId },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, run, undefined, 202);
    } catch (err) {
      const e = err as Error & { code?: string };
      const status = e.code === 'CONCURRENCY_CONFLICT' ? 409 : 400;
      h.sendErr(req, res, status, e.code ?? 'RUN_TRIGGER_FAILED', e.message);
    }
  });

  // ==================== SCHEDULER & CRON PREVIEW ====================
  app.post('/api/v1/cron/preview', h.authenticate, h.requirePermission('jobs:read'), (req, res) => {
    const parsed = validateWithZod(cronPreviewSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendOk(req, res, {
        valid: false,
        error: parsed.message,
        nextRuns: [],
        skippedSamples: [],
        descriptionIt: '',
        descriptionEn: '',
      });
      return;
    }
    const { expression, timezone, count, holidayCalendar, blackoutWindows } = parsed.data;

    const validation = validateCronExpression(expression);
    if (!validation.valid) {
      h.sendOk(req, res, {
        valid: false,
        error: validation.error,
        nextRuns: [],
        skippedSamples: [],
        descriptionIt: '',
        descriptionEn: '',
      });
      return;
    }
    if (!isValidTimezone(timezone)) {
      h.sendOk(req, res, {
        valid: false,
        error: `Invalid timezone: ${timezone}`,
        nextRuns: [],
        skippedSamples: [],
        descriptionIt: '',
        descriptionEn: '',
      });
      return;
    }
    const preview = previewCronSchedule(expression, count, timezone, new Date(), {
      holidayCalendar,
      blackoutWindows: blackoutWindows ?? [],
    });
    h.sendOk(req, res, {
      valid: true,
      nextRuns: preview.nextRuns,
      skippedSamples: preview.skippedSamples,
      descriptionIt: preview.descriptionIt,
      descriptionEn: preview.descriptionEn,
    });
  });

  const buildEnrichedLocks = () => {
    const rawLocks = executor.getActiveLocks();
    return rawLocks.map((lock) => {
      const job = store.db
        .prepare('SELECT name, concurrency_policy FROM jobs WHERE id = ?')
        .get(lock.jobId) as { name: string; concurrency_policy: string } | undefined;
      const run = store.db
        .prepare('SELECT started_at FROM job_runs WHERE id = ?')
        .get(lock.runId) as { started_at: string | null } | undefined;
      return {
        ...lock,
        jobName: job?.name ?? lock.jobId,
        concurrencyPolicy: job?.concurrency_policy ?? 'FORBID_OVERLAP',
        startedAt: run?.started_at ?? null,
      };
    });
  };

  app.get('/api/v1/scheduler/state', h.authenticate, h.requirePermission('jobs:read'), (req, res) => {
    const settings = store.getSetting<{ enabled: boolean; pollIntervalSec: number }>('scheduler', {
      enabled: true,
      pollIntervalSec: 10,
    });
    h.sendOk(req, res, {
      ...settings,
      activeLocks: buildEnrichedLocks(),
    });
  });

  app.put('/api/v1/scheduler/state', h.authenticate, h.requirePermission('jobs:write'), (req, res) => {
    const parsed = validateWithZod(schedulerStateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const { enabled, pollIntervalSec } = parsed.data;
    store.setSetting('scheduler', { enabled, pollIntervalSec });
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: enabled ? 'SCHEDULER_ENABLED' : 'SCHEDULER_PAUSED',
      resourceType: 'scheduler',
      resourceId: 'global',
      details: { enabled, pollIntervalSec },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { enabled, pollIntervalSec, activeLocks: buildEnrichedLocks() });
  });

  // ==================== RUNS & LIVE LOGS (SSE) ====================
  app.get('/api/v1/runs', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    try {
      const status = String(req.query.status ?? '').trim();
      const jobId = String(req.query.jobId ?? '').trim();
      const search = String(req.query.q ?? req.query.search ?? '').trim();
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? req.query.limit ?? 50) || 50));

      const paged = await store.repository.queryRunsPaginated({
        status: status && status !== 'ALL' ? status : undefined,
        jobId: jobId || undefined,
        search: search || undefined,
        page,
        pageSize,
      });
      h.sendOk(req, res, paged.items.map(mapRunRow), {
        page: paged.page,
        pageSize: paged.pageSize,
        total: paged.total,
        totalPages: paged.totalPages,
      });
    } catch (err) {
      h.sendErr(req, res, 500, 'RUNS_QUERY_FAILED', err instanceof Error ? err.message : 'Failed to query runs');
    }
  });

  app.get('/api/v1/runs/:runId/logs', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    try {
      const run = executor.getRunById(routeParam(req, 'runId'));
      if (!run) {
        h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
        return;
      }

      await logBatcher.flush();
      const wantsFull = req.query.full === '1' || req.query.full === 'true';

      if (wantsFull && run.logStorageBackend === 'garage' && run.logObjectKey && garage.isReady()) {
        try {
          const archived = await garage.getGzippedRunLogs(run.logObjectKey);
          h.sendOk(req, res, {
            run,
            source: 'garage',
            logs: archived.map((l, idx) => ({
              id: idx + 1,
              runId: run.id,
              ts: l.ts,
              stream: l.stream,
              line: l.line,
            })),
          });
          return;
        } catch {
          // Fallback to DB preview tail if Garage is temporarily unreachable
        }
      }

      const logs = store.db
        .prepare('SELECT id, run_id, ts, stream, line FROM job_run_logs WHERE run_id = ? ORDER BY id ASC')
        .all(run.id) as Array<{ id: number; run_id: string; ts: string; stream: 'stdout' | 'stderr' | 'system'; line: string }>;
      h.sendOk(req, res, {
        run,
        source: run.logStorageBackend === 'garage' ? 'db_tail' : 'db',
        logs: logs.map((l) => ({ id: l.id, runId: l.run_id, ts: l.ts, stream: l.stream, line: l.line })),
      });
    } catch (err) {
      h.sendErr(req, res, 500, 'RUN_LOGS_FAILED', err instanceof Error ? err.message : 'Failed to load run logs');
    }
  });

  app.get('/api/v1/runs/:runId/stream', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const run = executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }

    await logBatcher.flush();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const existing = store.db
      .prepare('SELECT id, run_id, ts, stream, line FROM job_run_logs WHERE run_id = ? ORDER BY id ASC')
      .all(run.id) as Array<{ id: number; run_id: string; ts: string; stream: string; line: string }>;

    let lastSentId = 0;
    for (const row of existing) {
      lastSentId = row.id;
      res.write(
        `event: log\ndata: ${JSON.stringify({ id: row.id, runId: row.run_id, ts: row.ts, stream: row.stream, line: row.line })}\n\n`
      );
    }

    res.write(
      `event: status\ndata: ${JSON.stringify({
        runId: run.id,
        jobId: run.jobId,
        status: run.status,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        finishedAt: run.finishedAt,
      })}\n\n`
    );

    if (run.status !== 'RUNNING' && run.status !== 'QUEUED') {
      res.end();
      return;
    }

    const offLog = eventBus.onRunLog(run.id, (entry) => {
      if (entry.id <= lastSentId) return;
      lastSentId = entry.id;
      res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
    });

    const offStatus = eventBus.onRunStatus(run.id, (ev) => {
      res.write(`event: status\ndata: ${JSON.stringify(ev)}\n\n`);
      if (ev.status !== 'RUNNING' && ev.status !== 'QUEUED') {
        cleanup();
        res.end();
      }
    });

    const ping = setInterval(() => {
      res.write(': ping\n\n');
    }, 15_000);

    const cleanup = () => {
      clearInterval(ping);
      offLog();
      offStatus();
    };
    req.on('close', cleanup);
  });

  app.post('/api/v1/runs/:runId/kill', h.authenticate, h.requirePermission('runs:kill'), (req, res) => {
    const killed = executor.killRun(routeParam(req, 'runId'));
    if (!killed) {
      h.sendErr(req, res, 404, 'RUN_NOT_ACTIVE', 'Run is not currently active');
      return;
    }
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'RUN_KILLED',
      resourceType: 'job_run',
      resourceId: routeParam(req, 'runId'),
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { runId: routeParam(req, 'runId'), killed: true });
  });

  // ==================== DLQ & REPLAY ====================
  app.get('/api/v1/dlq', h.authenticate, h.requirePermission('dlq:read'), (req, res) => {
    const rows = store.db
      .prepare(
        `SELECT d.*, j.name as job_name
         FROM job_dlq d JOIN jobs j ON j.id = d.job_id
         ORDER BY d.replayed ASC, d.created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        jobId: String(r.job_id),
        jobName: String(r.job_name),
        exitCode: r.exit_code === null ? null : Number(r.exit_code),
        errorCode: String(r.error_code),
        errorSummary: String(r.error_summary),
        envOverrides: JSON.parse(String(r.env_overrides_json ?? '{}')),
        replayed: Boolean(r.replayed),
        replayedRunId: r.replayed_run_id ? String(r.replayed_run_id) : null,
        createdAt: String(r.created_at),
      }))
    );
  });

  app.post('/api/v1/dlq/:dlqId/replay', h.authenticate, h.requirePermission('dlq:replay'), async (req, res) => {
    const parsed = validateWithZod(dlqReplaySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const row = store.db
      .prepare('SELECT id, job_id, env_overrides_json FROM job_dlq WHERE id = ?')
      .get(routeParam(req, 'dlqId')) as { id: string; job_id: string; env_overrides_json: string } | undefined;

    if (!row) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'DLQ entry not found');
      return;
    }

    const mergedOverrides = {
      ...(JSON.parse(row.env_overrides_json || '{}') as Record<string, string>),
      ...(parsed.data.envOverrides ?? {}),
    };

    try {
      const run = await executor.triggerJob(row.job_id, {
        trigger: 'REPLAY',
        envOverrides: mergedOverrides,
        dlqId: row.id,
        traceId: req.traceContext?.traceId,
        parentSpanId: req.traceContext?.spanId,
        actorEmail: req.actor!.email,
      });
      store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'DLQ_REPLAYED',
        resourceType: 'dlq',
        resourceId: row.id,
        details: { newRunId: run.id, jobId: row.job_id },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, run, undefined, 202);
    } catch (err) {
      h.sendErr(req, res, 400, 'REPLAY_FAILED', err instanceof Error ? err.message : 'Replay failed');
    }
  });

  app.post('/api/v1/dlq/replay-bulk', h.authenticate, h.requirePermission('dlq:replay'), async (req, res) => {
    const parsed = validateWithZod(dlqBulkReplaySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const ids = parsed.data.ids;
    const results: Array<{ dlqId: string; runId?: string; error?: string }> = [];
    for (const id of ids) {
      const row = store.db
        .prepare('SELECT id, job_id, env_overrides_json FROM job_dlq WHERE id = ? AND replayed = 0')
        .get(id) as { id: string; job_id: string; env_overrides_json: string } | undefined;
      if (!row) continue;
      try {
        const run = await executor.triggerJob(row.job_id, {
          trigger: 'REPLAY',
          envOverrides: JSON.parse(row.env_overrides_json || '{}'),
          dlqId: row.id,
          traceId: req.traceContext?.traceId,
          parentSpanId: req.traceContext?.spanId,
          actorEmail: req.actor!.email,
        });
        results.push({ dlqId: id, runId: run.id });
      } catch (err) {
        results.push({ dlqId: id, error: err instanceof Error ? err.message : 'Failed' });
      }
    }
    h.sendOk(req, res, results, { total: results.length }, 202);
  });
}
