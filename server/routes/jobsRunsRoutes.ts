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
  routeParam,
  schedulerStateSchema,
  validateWithZod,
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
  app.get('/api/v1/dashboard/summary', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    const [summary, schedulerCfg] = await Promise.all([
      store.repos.jobs.getDashboardSummary(),
      store.getSetting<{ enabled: boolean; pollIntervalSec: number }>('scheduler', {
        enabled: true,
        pollIntervalSec: 10,
      }),
    ]);

    const activeJobs = summary.jobRows
      .filter((r) => r.status === 'ACTIVE' || r.status === 'RUNNING')
      .reduce((acc, r) => acc + r.count, 0);
    const totalJobs = summary.jobRows.reduce((acc, r) => acc + r.count, 0);
    const totalRuns24h = summary.run24hRows.reduce((acc, r) => acc + r.count, 0);
    const completed24h = summary.run24hRows
      .filter((r) => r.status !== 'RUNNING' && r.status !== 'QUEUED')
      .reduce((acc, r) => acc + r.count, 0);
    const succeeded24h = summary.run24hRows.find((r) => r.status === 'SUCCESS')?.count ?? 0;
    const successRate24h = completed24h > 0 ? Number(((succeeded24h / completed24h) * 100).toFixed(1)) : 100;

    h.sendOk(req, res, {
      kpis: {
        activeJobs,
        totalJobs,
        successRate24h,
        totalRuns24h,
        runningNow: summary.runningNow,
        openFailures: summary.dlqOpen,
      },
      schedulerEnabled: schedulerCfg.enabled,
      recentRuns: summary.recentRuns.map(mapRunRow),
      upcomingJobs: summary.upcomingJobs.map(mapJobRow),
      liveRuns: summary.liveRuns.map(mapRunRow),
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

      const paged = await store.repos.jobs.listJobsPaginated({
        search: q || undefined,
        status: status && status !== 'ALL' ? status : undefined,
        runtime: runtime && runtime !== 'ALL' ? runtime : undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      const totalPages = Math.max(1, Math.ceil(paged.total / pageSize));
      const jobs = paged.items.map(mapJobRow);
      h.sendOk(req, res, jobs, {
        page,
        pageSize,
        total: paged.total,
        totalPages,
      });
    } catch (err) {
      h.sendErr(req, res, 500, 'JOBS_QUERY_FAILED', err instanceof Error ? err.message : 'Failed to query jobs');
    }
  });

  app.post('/api/v1/jobs', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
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
    const allowedMountIds = (await executor.resolveAllowedMounts(rawMountIds)).map((m) => m.id);
    const targetAgentTag =
      body.targetAgentTag && body.targetAgentTag.trim()
        ? body.targetAgentTag.trim().toLowerCase().slice(0, 64)
        : null;

    const id = crypto.randomUUID();
    const baseSlug = slugify(body.slug || name);
    const slugExists = await store.repos.jobs.getJobBySlug(baseSlug);
    const slug = slugExists ? `${baseSlug}-${crypto.randomBytes(2).toString('hex')}` : baseSlug;
    const now = new Date();
    const status = body.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
    const misfirePolicy = body.misfirePolicy;
    const misfireGraceSec = body.misfireGraceSec;
    const holidayCalendar = body.holidayCalendar;
    const blackoutWindows = body.blackoutWindows ?? [];
    const nextRunIso =
      status === 'ACTIVE'
        ? (getNextCronRuns(cronExpression, 1, timezone, now, { holidayCalendar, blackoutWindows })[0] ?? null)
        : null;
    const tags = body.tags ?? [];
    const secretKeys = body.secretKeys ?? [];

    await store.repos.jobs.createJob({
      id,
      name,
      slug,
      description: String(body.description ?? ''),
      tagsJson: JSON.stringify(tags),
      runtime,
      status,
      cronExpression,
      timezone,
      workingDir: body.workingDir ? String(body.workingDir) : null,
      timeoutSeconds: body.timeoutSeconds,
      maxRetries: body.maxRetries,
      retryBackoffSec: body.retryBackoffSec,
      concurrencyPolicy: body.concurrencyPolicy,
      misfirePolicy,
      misfireGraceSec,
      holidayCalendar,
      blackoutWindowsJson: JSON.stringify(blackoutWindows),
      expectedExitCode: body.expectedExitCode,
      secretKeysJson: JSON.stringify(secretKeys),
      isolationMode,
      containerImage,
      memoryLimitMb,
      cpuLimit,
      networkMode,
      allowedMountIdsJson: JSON.stringify(allowedMountIds),
      targetAgentTag,
      currentVersion: 1,
      scriptBody,
      httpUrl: body.httpUrl ? String(body.httpUrl) : null,
      httpMethod: body.httpMethod ? String(body.httpMethod) : null,
      httpHeadersJson: JSON.stringify(body.httpHeaders ?? {}),
      nextRunAt: nextRunIso ? new Date(nextRunIso) : null,
      createdAt: now,
      updatedAt: now,
    });

    await store.repos.jobs.insertJobVersion({
      id: `ver_${crypto.randomBytes(6).toString('hex')}`,
      jobId: id,
      version: 1,
      scriptBody,
      scriptSha256: sha256Hex(scriptBody),
      changeNote: String(body.changeNote ?? 'Initial version'),
      createdBy: req.actor!.email,
      createdAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_CREATED',
      resourceType: 'job',
      resourceId: id,
      details: { name, runtime, cronExpression },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, await executor.getJobById(id), undefined, 201);
  });

  app.put('/api/v1/jobs/:jobId', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const existing = await executor.getJobById(routeParam(req, 'jobId'));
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
      ? (await executor.resolveAllowedMounts(body.allowedMountIds.map(String))).map((m) => m.id)
      : existing.allowedMountIds;
    const targetAgentTag =
      body.targetAgentTag !== undefined
        ? body.targetAgentTag && String(body.targetAgentTag).trim()
          ? String(body.targetAgentTag).trim().toLowerCase().slice(0, 64)
          : null
        : existing.targetAgentTag;

    const now = new Date();
    const scriptChanged = scriptBody !== existing.scriptBody;
    const nextVersion = scriptChanged ? existing.currentVersion + 1 : existing.currentVersion;
    const status = body.status !== undefined ? String(body.status) : existing.status;
    const misfirePolicy = body.misfirePolicy ?? existing.misfirePolicy;
    const misfireGraceSec = Math.min(86400, Math.max(15, Number(body.misfireGraceSec ?? existing.misfireGraceSec)));
    const holidayCalendar = body.holidayCalendar ?? existing.holidayCalendar;
    const blackoutWindows = body.blackoutWindows !== undefined ? body.blackoutWindows : existing.blackoutWindows;
    const nextRunIso =
      status === 'PAUSED'
        ? null
        : (getNextCronRuns(cronExpression, 1, timezone, now, { holidayCalendar, blackoutWindows })[0] ?? null);

    await store.repos.jobs.updateJob(existing.id, {
      name,
      description: body.description !== undefined ? String(body.description) : existing.description,
      tagsJson: JSON.stringify(Array.isArray(body.tags) ? body.tags.map(String) : existing.tags),
      runtime,
      status,
      cronExpression,
      timezone,
      workingDir: body.workingDir !== undefined ? (body.workingDir ? String(body.workingDir) : null) : existing.workingDir,
      timeoutSeconds: Math.min(3600, Math.max(1, Number(body.timeoutSeconds ?? existing.timeoutSeconds))),
      maxRetries: Math.min(10, Math.max(0, Number(body.maxRetries ?? existing.maxRetries))),
      retryBackoffSec: Math.min(300, Math.max(1, Number(body.retryBackoffSec ?? existing.retryBackoffSec))),
      concurrencyPolicy: body.concurrencyPolicy ?? existing.concurrencyPolicy,
      misfirePolicy,
      misfireGraceSec,
      holidayCalendar,
      blackoutWindowsJson: JSON.stringify(blackoutWindows),
      expectedExitCode: body.expectedExitCode !== undefined ? Number(body.expectedExitCode) : existing.expectedExitCode,
      secretKeysJson: JSON.stringify(Array.isArray(body.secretKeys) ? body.secretKeys.map(String) : existing.secretKeys),
      isolationMode,
      containerImage,
      memoryLimitMb,
      cpuLimit,
      networkMode,
      allowedMountIdsJson: JSON.stringify(allowedMountIds),
      targetAgentTag,
      currentVersion: nextVersion,
      scriptBody,
      httpUrl: body.httpUrl !== undefined ? (body.httpUrl ? String(body.httpUrl) : null) : (existing.httpUrl ?? null),
      httpMethod:
        body.httpMethod !== undefined ? (body.httpMethod ? String(body.httpMethod) : null) : (existing.httpMethod ?? null),
      httpHeadersJson: JSON.stringify(body.httpHeaders ?? existing.httpHeaders ?? {}),
      nextRunAt: nextRunIso ? new Date(nextRunIso) : null,
      updatedAt: now,
    });

    if (scriptChanged) {
      await store.repos.jobs.insertJobVersion({
        id: `ver_${crypto.randomBytes(6).toString('hex')}`,
        jobId: existing.id,
        version: nextVersion,
        scriptBody,
        scriptSha256: sha256Hex(scriptBody),
        changeNote: String(body.changeNote ?? `Updated to v${nextVersion}`),
        createdBy: req.actor!.email,
        createdAt: now,
      });
    }

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_UPDATED',
      resourceType: 'job',
      resourceId: existing.id,
      details: { version: nextVersion, scriptChanged, status },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, await executor.getJobById(existing.id));
  });

  app.post('/api/v1/jobs/:jobId/toggle', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const job = await executor.getJobById(routeParam(req, 'jobId'));
    if (!job) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    const nextStatus = job.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED';
    const now = new Date();
    const nextRunIso =
      nextStatus === 'ACTIVE'
        ? (getNextCronRuns(job.cronExpression, 1, job.timezone, now, {
            holidayCalendar: job.holidayCalendar,
            blackoutWindows: job.blackoutWindows,
          })[0] ?? null)
        : null;
    await store.repos.jobs.updateJob(job.id, {
      status: nextStatus,
      nextRunAt: nextRunIso ? new Date(nextRunIso) : null,
      updatedAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: nextStatus === 'PAUSED' ? 'JOB_PAUSED' : 'JOB_RESUMED',
      resourceType: 'job',
      resourceId: job.id,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, await executor.getJobById(job.id));
  });

  app.post('/api/v1/jobs/:jobId/clone', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const source = await executor.getJobById(routeParam(req, 'jobId'));
    if (!source) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date();
    const newName = `${source.name} (Copy)`;
    const slug = `${slugify(source.slug)}-copy-${crypto.randomBytes(2).toString('hex')}`;

    await store.repos.jobs.createJob({
      id,
      name: newName,
      slug,
      description: source.description,
      tagsJson: JSON.stringify(source.tags),
      runtime: source.runtime,
      status: 'PAUSED',
      cronExpression: source.cronExpression,
      timezone: source.timezone,
      workingDir: source.workingDir,
      timeoutSeconds: source.timeoutSeconds,
      maxRetries: source.maxRetries,
      retryBackoffSec: source.retryBackoffSec,
      concurrencyPolicy: source.concurrencyPolicy,
      misfirePolicy: source.misfirePolicy,
      misfireGraceSec: source.misfireGraceSec,
      holidayCalendar: source.holidayCalendar,
      blackoutWindowsJson: JSON.stringify(source.blackoutWindows),
      expectedExitCode: source.expectedExitCode,
      secretKeysJson: JSON.stringify(source.secretKeys),
      isolationMode: source.isolationMode,
      containerImage: source.containerImage,
      memoryLimitMb: source.memoryLimitMb,
      cpuLimit: source.cpuLimit,
      networkMode: source.networkMode,
      allowedMountIdsJson: JSON.stringify(source.allowedMountIds),
      targetAgentTag: source.targetAgentTag,
      currentVersion: 1,
      scriptBody: source.scriptBody,
      httpUrl: source.httpUrl ?? null,
      httpMethod: source.httpMethod ?? null,
      httpHeadersJson: JSON.stringify(source.httpHeaders ?? {}),
      nextRunAt: null,
      createdAt: now,
      updatedAt: now,
    });

    await store.repos.jobs.insertJobVersion({
      id: `ver_${crypto.randomBytes(6).toString('hex')}`,
      jobId: id,
      version: 1,
      scriptBody: source.scriptBody,
      scriptSha256: sha256Hex(source.scriptBody),
      changeNote: `Cloned from ${source.slug} v${source.currentVersion}`,
      createdBy: req.actor!.email,
      createdAt: now,
    });

    h.sendOk(req, res, await executor.getJobById(id), undefined, 201);
  });

  app.delete('/api/v1/jobs/:jobId', h.authenticate, h.requirePermission('jobs:delete'), async (req, res) => {
    const job = await executor.getJobById(routeParam(req, 'jobId'));
    if (!job) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    await store.repos.jobs.deleteJob(job.id);
    await store.appendAudit({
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

  app.get('/api/v1/jobs/:jobId/versions', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    const rows = await store.repos.jobs.listJobVersions(routeParam(req, 'jobId'));
    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: r.id,
        jobId: r.jobId,
        version: r.version,
        scriptBody: r.scriptBody,
        scriptSha256: r.scriptSha256,
        changeNote: r.changeNote,
        createdBy: r.createdBy,
        createdAt: r.createdAt,
      }))
    );
  });

  app.post('/api/v1/jobs/:jobId/rollback', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const parsed = validateWithZod(jobRollbackSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const targetVersion = parsed.data.version;
    const job = await executor.getJobById(routeParam(req, 'jobId'));
    if (!job) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Job not found');
      return;
    }
    const ver = await store.repos.jobs.getJobVersion(job.id, targetVersion);
    if (!ver) {
      h.sendErr(req, res, 404, 'VERSION_NOT_FOUND', `Version v${targetVersion} not found`);
      return;
    }
    const newVersion = job.currentVersion + 1;
    const now = new Date();
    await store.repos.jobs.updateJob(job.id, {
      scriptBody: ver.scriptBody,
      currentVersion: newVersion,
      updatedAt: now,
    });
    await store.repos.jobs.insertJobVersion({
      id: `ver_${crypto.randomBytes(6).toString('hex')}`,
      jobId: job.id,
      version: newVersion,
      scriptBody: ver.scriptBody,
      scriptSha256: sha256Hex(ver.scriptBody),
      changeNote: `Rollback to v${targetVersion}`,
      createdBy: req.actor!.email,
      createdAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'JOB_ROLLBACK',
      resourceType: 'job',
      resourceId: job.id,
      details: { fromVersion: job.currentVersion, restoredFrom: targetVersion, newVersion },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, await executor.getJobById(job.id));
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
      await store.appendAudit({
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

  const buildEnrichedLocks = async () => {
    const [distributedLocks] = await Promise.all([store.repos.jobs.listActiveJobLocks()]);
    const lockMap = new Map<string, { jobId: string; runId: string }>();
    for (const l of distributedLocks) {
      lockMap.set(l.jobId, { jobId: l.jobId, runId: l.runId });
    }
    for (const l of executor.getActiveLocks()) {
      lockMap.set(l.jobId, l);
    }

    return Promise.all(
      Array.from(lockMap.values()).map(async (lock) => {
        const [job, run] = await Promise.all([
          store.repos.jobs.getJobById(lock.jobId),
          store.repos.jobs.getRunById(lock.runId),
        ]);
        return {
          ...lock,
          jobName: job?.name ?? lock.jobId,
          concurrencyPolicy: job?.concurrencyPolicy ?? 'FORBID_OVERLAP',
          startedAt: run?.startedAt ?? null,
        };
      })
    );
  };

  app.get('/api/v1/scheduler/state', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    const [settings, activeLocks] = await Promise.all([
      store.getSetting<{ enabled: boolean; pollIntervalSec: number }>('scheduler', {
        enabled: true,
        pollIntervalSec: 10,
      }),
      buildEnrichedLocks(),
    ]);
    h.sendOk(req, res, {
      ...settings,
      activeLocks,
    });
  });

  app.put('/api/v1/scheduler/state', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const parsed = validateWithZod(schedulerStateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const { enabled, pollIntervalSec } = parsed.data;
    await store.setSetting('scheduler', { enabled, pollIntervalSec });
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: enabled ? 'SCHEDULER_ENABLED' : 'SCHEDULER_PAUSED',
      resourceType: 'scheduler',
      resourceId: 'global',
      details: { enabled, pollIntervalSec },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { enabled, pollIntervalSec, activeLocks: await buildEnrichedLocks() });
  });

  // ==================== RUNS & LIVE LOGS (SSE) ====================
  app.get('/api/v1/runs', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    try {
      const status = String(req.query.status ?? '').trim();
      const jobId = String(req.query.jobId ?? '').trim();
      const search = String(req.query.q ?? req.query.search ?? '').trim();
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? req.query.limit ?? 50) || 50));

      const paged = await store.repos.jobs.listRunsPaginated({
        status: status && status !== 'ALL' ? status : undefined,
        jobId: jobId || undefined,
        search: search || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      const totalPages = Math.max(1, Math.ceil(paged.total / pageSize));
      h.sendOk(
        req,
        res,
        paged.items.map(mapRunRow),
        {
          page,
          pageSize,
          total: paged.total,
          totalPages,
        }
      );
    } catch (err) {
      h.sendErr(req, res, 500, 'RUNS_QUERY_FAILED', err instanceof Error ? err.message : 'Failed to query runs');
    }
  });

  app.get('/api/v1/runs/:runId/logs', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    try {
      const run = await executor.getRunById(routeParam(req, 'runId'));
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

      const logs = await store.repos.jobs.listRunLogs(run.id);
      h.sendOk(req, res, {
        run,
        source: run.logStorageBackend === 'garage' ? 'db_tail' : 'db',
        logs,
      });
    } catch (err) {
      h.sendErr(req, res, 500, 'RUN_LOGS_FAILED', err instanceof Error ? err.message : 'Failed to load run logs');
    }
  });

  app.get('/api/v1/runs/:runId/stream', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const run = await executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }

    await logBatcher.flush();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const existing = await store.repos.jobs.listRunLogs(run.id);

    let lastSentId = 0;
    for (const row of existing) {
      lastSentId = row.id;
      res.write(`event: log\ndata: ${JSON.stringify(row)}\n\n`);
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

  app.post('/api/v1/runs/:runId/kill', h.authenticate, h.requirePermission('runs:kill'), async (req, res) => {
    const killed = await executor.killRun(routeParam(req, 'runId'));
    if (!killed) {
      h.sendErr(req, res, 404, 'RUN_NOT_ACTIVE', 'Run is not currently active');
      return;
    }
    await store.appendAudit({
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
  app.get('/api/v1/dlq', h.authenticate, h.requirePermission('dlq:read'), async (req, res) => {
    const rows = await store.repos.jobs.listDlq(true);
    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: r.id,
        runId: r.runId,
        jobId: r.jobId,
        jobName: r.jobName,
        exitCode: r.exitCode,
        errorCode: r.errorCode,
        errorSummary: r.errorSummary,
        envOverrides: JSON.parse(r.envOverridesJson || '{}'),
        replayed: Boolean(r.replayed),
        replayedRunId: r.replayedRunId ?? null,
        createdAt: r.createdAt,
      }))
    );
  });

  app.post('/api/v1/dlq/:dlqId/replay', h.authenticate, h.requirePermission('dlq:replay'), async (req, res) => {
    const parsed = validateWithZod(dlqReplaySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const row = await store.repos.jobs.getDlqById(routeParam(req, 'dlqId'));
    if (!row) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'DLQ entry not found');
      return;
    }

    const mergedOverrides = {
      ...(JSON.parse(row.envOverridesJson || '{}') as Record<string, string>),
      ...(parsed.data.envOverrides ?? {}),
    };

    try {
      const run = await executor.triggerJob(row.jobId, {
        trigger: 'REPLAY',
        envOverrides: mergedOverrides,
        dlqId: row.id,
        traceId: req.traceContext?.traceId,
        parentSpanId: req.traceContext?.spanId,
        actorEmail: req.actor!.email,
      });
      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'DLQ_REPLAYED',
        resourceType: 'dlq',
        resourceId: row.id,
        details: { newRunId: run.id, jobId: row.jobId },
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
      const row = await store.repos.jobs.getDlqById(id);
      if (!row || row.replayed) continue;
      try {
        const run = await executor.triggerJob(row.jobId, {
          trigger: 'REPLAY',
          envOverrides: JSON.parse(row.envOverridesJson || '{}'),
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
