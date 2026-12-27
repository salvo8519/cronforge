import type { Express, NextFunction, Request, Response } from 'express';
import type { DagService } from '../dag.js';
import type { ControlPlaneDb } from '../db.js';
import type { JobExecutor } from '../executor.js';
import { testConnectorConnection } from '../nativeConnectors.js';
import type { ResultDeliveryService } from '../resultDelivery.js';
import { assertSafeOutboundUrl } from '../security.js';
import type { SseTicketStore } from '../sseTickets.js';
import type { Permission } from '../types.js';
import {
  artifactUploadSchema,
  dagDependencySchema,
  dispatchJobSchema,
  resultAckSchema,
  routeParam,
  sseTicketSchema,
  stateTransitionRuleCreateSchema,
  testConnectorSchema,
  validateWithZod,
} from '../validation.js';

export interface RouteHelpers {
  authenticate: (req: Request, res: Response, next: NextFunction) => void | Promise<void>;
  requirePermission: (perm: Permission) => (req: Request, res: Response, next: NextFunction) => void;
  sendOk: <T>(req: Request, res: Response, data: T, meta?: Record<string, unknown>, status?: number) => void;
  sendErr: (req: Request, res: Response, status: number, code: string, message: string, details?: unknown) => void;
}

export function registerAsyncConnectorsAndDagRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    executor: JobExecutor;
    dag: DagService;
    sseTickets: SseTicketStore;
    resultDelivery: ResultDeliveryService;
  },
  h: RouteHelpers
): void {
  const { store, executor, dag, sseTickets, resultDelivery } = deps;

  // ==================== SSE SINGLE-USE HANDSHAKE TICKETS (30s TTL) ====================
  app.post('/api/v1/events/ticket', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const parsed = validateWithZod(sseTicketSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const actor = req.actor!;
    const issued = await sseTickets.issue({
      userId: actor.id,
      email: actor.email,
      roleId: actor.roleId,
      permissions: Array.from(actor.permissions),
      scope: parsed.data.scope,
      runId: parsed.data.runId,
    });
    h.sendOk(req, res, issued, undefined, 201);
  });

  // ==================== ASYNC DISPATCH & POLLING API (ERP / NAS / EXTERNAL INTEGRATIONS) ====================
  app.post('/api/v1/jobs/:jobId/dispatch', h.authenticate, h.requirePermission('jobs:run'), async (req, res) => {
    const parsed = validateWithZod(dispatchJobSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const headerIdem = String(req.headers['idempotency-key'] ?? '').trim();
    const idempotencyKey = (parsed.data.idempotencyKey || headerIdem || '').slice(0, 128) || null;

    if (idempotencyKey) {
      const existingRunId = await resultDelivery.findIdempotentRunId(routeParam(req, 'jobId'), idempotencyKey);
      if (existingRunId) {
        const existingRun = await executor.getRunById(existingRunId);
        if (existingRun) {
          res.setHeader('X-Idempotent-Replay', 'true');
          h.sendOk(
            req,
            res,
            {
              runId: existingRun.id,
              jobId: existingRun.jobId,
              jobName: existingRun.jobName,
              status: existingRun.status,
              idempotentReplay: true,
              idempotencyKey,
              workflowRunId: existingRun.workflowRunId ?? null,
              correlationId: existingRun.correlationId ?? null,
              traceId: existingRun.traceId ?? null,
              executionMode: existingRun.executionMode,
              statusUrl: `/api/v1/runs/${existingRun.id}/status`,
              resultUrl: `/api/v1/runs/${existingRun.id}/result`,
              ackUrl: `/api/v1/runs/${existingRun.id}/result/ack`,
              logsUrl: `/api/v1/runs/${existingRun.id}/logs`,
              startedAt: existingRun.startedAt,
            },
            undefined,
            200
          );
          return;
        }
      }
    }

    let safeCallbackUrl: string | undefined;
    if (parsed.data.callbackUrl) {
      try {
        safeCallbackUrl = (await assertSafeOutboundUrl(parsed.data.callbackUrl)).toString();
      } catch (err) {
        h.sendErr(
          req,
          res,
          400,
          'INVALID_CALLBACK_URL',
          err instanceof Error ? err.message : 'Callback URL failed outbound safety policy'
        );
        return;
      }
    }

    try {
      const run = await executor.triggerJob(routeParam(req, 'jobId'), {
        trigger: req.actor!.type === 'api_key' ? 'API' : 'MANUAL',
        dryRun: Boolean(parsed.data.dryRun),
        envOverrides: parsed.data.envOverrides ?? {},
        workflowRunId: parsed.data.workflowRunId,
        correlationId: parsed.data.correlationId,
        callbackUrl: safeCallbackUrl,
        actorEmail: req.actor!.email,
        traceId: req.traceContext?.traceId,
        parentSpanId: req.traceContext?.spanId,
      });

      await resultDelivery.registerPendingResult({
        runId: run.id,
        jobId: run.jobId,
        correlationId: run.correlationId,
        idempotencyKey,
        dataSchema: parsed.data.dataSchema ?? null,
        ttlSeconds: parsed.data.resultTtlSeconds,
        includeOutputInCallback: Boolean(parsed.data.includeOutputInCallback),
      });

      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'JOB_ASYNC_DISPATCHED',
        resourceType: 'job_run',
        resourceId: run.id,
        details: {
          jobId: run.jobId,
          correlationId: run.correlationId,
          idempotencyKey,
          dataSchema: parsed.data.dataSchema ?? null,
          workflowRunId: run.workflowRunId,
          traceId: run.traceId ?? null,
          hasCallback: Boolean(safeCallbackUrl),
          includeOutputInCallback: Boolean(parsed.data.includeOutputInCallback),
        },
        ipAddress: req.ip,
      });

      h.sendOk(
        req,
        res,
        {
          runId: run.id,
          jobId: run.jobId,
          jobName: run.jobName,
          status: run.status,
          schemaVersion: 'cronforge.result.v1',
          idempotentReplay: false,
          idempotencyKey,
          workflowRunId: run.workflowRunId ?? null,
          correlationId: run.correlationId ?? null,
          traceId: run.traceId ?? null,
          executionMode: run.executionMode,
          statusUrl: `/api/v1/runs/${run.id}/status`,
          resultUrl: `/api/v1/runs/${run.id}/result`,
          ackUrl: `/api/v1/runs/${run.id}/result/ack`,
          logsUrl: `/api/v1/runs/${run.id}/logs`,
          startedAt: run.startedAt,
        },
        undefined,
        202
      );
    } catch (err) {
      const code = (err as Error & { code?: string }).code;
      const status = code === 'CONCURRENCY_CONFLICT' ? 409 : 400;
      h.sendErr(req, res, status, code ?? 'DISPATCH_FAILED', err instanceof Error ? err.message : 'Dispatch failed');
    }
  });

  app.get('/api/v1/runs/:runId/status', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const run = await executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    const terminal = run.status !== 'QUEUED' && run.status !== 'RUNNING';
    h.sendOk(req, res, {
      runId: run.id,
      jobId: run.jobId,
      jobName: run.jobName ?? null,
      status: run.status,
      terminal,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      executionMode: run.executionMode,
      worker: run.worker,
      attempt: run.attempt,
      maxAttempts: run.maxAttempts,
      workflowRunId: run.workflowRunId ?? null,
      correlationId: run.correlationId ?? null,
      traceId: run.traceId ?? null,
      spanId: run.spanId ?? null,
      errorMessage: run.errorMessage,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    });
  });

  const scrubConnectorOutput = (value: unknown, redactList: string[]): unknown => {
    if (redactList.length === 0) return value;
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
      return value.map((item) => scrubConnectorOutput(item, redactList));
    }
    if (value && typeof value === 'object') {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        clean[k] = scrubConnectorOutput(v, redactList);
      }
      return clean;
    }
    return value;
  };

  // ==================== INTERACTIVE NAS / SFTP / SMTP CONNECTION TESTER ====================
  app.post('/api/v1/connectors/test', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const parsed = validateWithZod(testConnectorSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { runtime, scriptBody, jobId, allowedMountIds, secretKeys, envOverrides } = parsed.data;
    if ((secretKeys?.length ?? 0) > 0 && !req.actor!.permissions.has('secrets:read')) {
      h.sendErr(req, res, 403, 'FORBIDDEN', 'Missing required permission: secrets:read to test connectors with Vault secrets');
      return;
    }

    const resolvedMounts = await executor.resolveAllowedMounts(allowedMountIds ?? []);
    const mounts = resolvedMounts.map((m) => ({
      hostPath: m.hostPath,
      containerPath: m.containerPath,
      accessMode: m.accessMode,
    }));

    const { envMap, redactList } = await executor.resolveSecretsForKeys(secretKeys ?? [], jobId ?? null);
    const mergedEnv = { ...envMap, ...(envOverrides ?? {}) };

    const rawResult = await testConnectorConnection({
      runtime,
      scriptBody,
      env: mergedEnv,
      mounts,
    });

    const result = {
      ...rawResult,
      summary: String(scrubConnectorOutput(rawResult.summary, redactList)),
      details: scrubConnectorOutput(rawResult.details, redactList) as Record<string, unknown>,
    };

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'CONNECTOR_CONNECTION_TESTED',
      resourceType: 'connector',
      resourceId: jobId || runtime,
      details: { runtime, ok: result.ok, latencyMs: result.latencyMs },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, result);
  });

  // ==================== WORKFLOW DAG ORCHESTRATION ROUTES ====================
  app.get('/api/v1/dag/graph', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    h.sendOk(req, res, await dag.getGraphSnapshot());
  });

  app.post('/api/v1/dag/dependencies', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const parsed = validateWithZod(dagDependencySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    try {
      const dep = await dag.addDependency({
        parentJobId: parsed.data.parentJobId,
        childJobId: parsed.data.childJobId,
        condition: parsed.data.condition,
        joinMode: parsed.data.joinMode,
        actor: { id: req.actor!.id, email: req.actor!.email, ip: req.ip },
      });
      h.sendOk(req, res, dep, undefined, 201);
    } catch (err) {
      h.sendErr(req, res, 400, 'DAG_VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid dependency');
    }
  });

  app.delete('/api/v1/dag/dependencies/:depId', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const deleted = await dag.removeDependency(routeParam(req, 'depId'), {
      id: req.actor!.id,
      email: req.actor!.email,
      ip: req.ip,
    });
    if (!deleted) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'DAG dependency not found');
      return;
    }
    h.sendOk(req, res, { deleted: true, id: routeParam(req, 'depId') });
  });

  // ==================== PROTECTED ASYNC RESULT PULL, ACK & CLAIM-CHECK ARTIFACTS ====================
  app.get('/api/v1/runs/:runId/result', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const run = await executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    const includePresigned = req.query.presign === '1' || req.query.presign === 'true';
    const envelope = await resultDelivery.buildResultEnvelope(run, { includePresigned, incrementFetch: true });
    if (!envelope) {
      h.sendErr(req, res, 404, 'RESULT_NOT_FOUND', 'Result record not found');
      return;
    }
    if (envelope.delivery.state === 'PENDING') {
      res.setHeader('Retry-After', '3');
      h.sendOk(req, res, envelope, undefined, 202);
      return;
    }
    if (envelope.delivery.state === 'EXPIRED') {
      h.sendOk(req, res, envelope, undefined, 410);
      return;
    }
    h.sendOk(req, res, envelope);
  });

  app.post('/api/v1/runs/:runId/result/ack', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const parsed = validateWithZod(resultAckSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const run = await executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    const acked = await resultDelivery.acknowledgeResult({
      run,
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      note: parsed.data.note,
      ipAddress: req.ip,
    });
    if (!acked.ok) {
      h.sendErr(req, res, acked.status, acked.code, acked.message);
      return;
    }
    h.sendOk(req, res, {
      alreadyConsumed: acked.alreadyConsumed,
      result: acked.envelope,
    });
  });

  app.get('/api/v1/async/results/by-correlation/:correlationId', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const runId = await resultDelivery.findLatestRunIdByCorrelation(routeParam(req, 'correlationId'));
    if (!runId) {
      h.sendErr(req, res, 404, 'NOT_FOUND', `No async run found for correlationId "${routeParam(req, 'correlationId')}"`);
      return;
    }
    const run = await executor.getRunById(runId);
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    const includePresigned = req.query.presign === '1' || req.query.presign === 'true';
    const envelope = await resultDelivery.buildResultEnvelope(run, { includePresigned, incrementFetch: true });
    if (!envelope) {
      h.sendErr(req, res, 404, 'RESULT_NOT_FOUND', 'Result record not found');
      return;
    }
    const status = envelope.delivery.state === 'PENDING' ? 202 : envelope.delivery.state === 'EXPIRED' ? 410 : 200;
    if (status === 202) res.setHeader('Retry-After', '3');
    h.sendOk(req, res, envelope, undefined, status);
  });

  app.get('/api/v1/runs/:runId/artifacts', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const run = await executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    const includePresigned = req.query.presign === '1' || req.query.presign === 'true';
    h.sendOk(req, res, await resultDelivery.listArtifactDescriptors(run.id, includePresigned));
  });

  app.post('/api/v1/runs/:runId/artifacts', h.authenticate, h.requirePermission('jobs:run'), async (req, res) => {
    const parsed = validateWithZod(artifactUploadSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const run = await executor.getRunById(routeParam(req, 'runId'));
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    try {
      const content = Buffer.from(parsed.data.contentBase64, 'base64');
      const stored = await resultDelivery.storeArtifact({
        run,
        name: parsed.data.name,
        mimeType: parsed.data.mimeType,
        content,
        ttlSeconds: parsed.data.ttlSeconds,
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        ipAddress: req.ip,
      });
      h.sendOk(req, res, stored, undefined, 201);
    } catch (err) {
      h.sendErr(req, res, 400, 'ARTIFACT_STORE_FAILED', err instanceof Error ? err.message : 'Failed to store artifact');
    }
  });

  app.get('/api/v1/runs/:runId/artifacts/:artifactId/download', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const mode = req.query.mode === 'presign' ? 'presign' : 'stream';
    const resolved = await resultDelivery.resolveArtifactDownload({
      runId: routeParam(req, 'runId'),
      artifactId: routeParam(req, 'artifactId'),
      mode,
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      ipAddress: req.ip,
    });
    if (!resolved.ok) {
      h.sendErr(req, res, resolved.status, resolved.code, resolved.message);
      return;
    }
    if (resolved.mode === 'presign') {
      h.sendOk(req, res, {
        artifactId: resolved.descriptor.artifactId,
        name: resolved.descriptor.name,
        sha256: resolved.descriptor.sha256,
        storage: resolved.descriptor.storage,
        presignedUrl: resolved.presignedUrl,
        expiresAt: resolved.presignedExpiresAt,
      });
      return;
    }
    const safeFileName = resolved.descriptor.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const rawMime = resolved.descriptor.mimeType.trim().toLowerCase();
    const ACTIVE_BROWSER_MIMES = new Set([
      'text/html',
      'application/xhtml+xml',
      'image/svg+xml',
      'text/javascript',
      'application/javascript',
      'application/x-javascript',
      'text/xml',
      'application/xml',
    ]);
    const safeMime =
      !ACTIVE_BROWSER_MIMES.has(rawMime) &&
      /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i.test(rawMime)
        ? rawMime
        : 'application/octet-stream';
    res.setHeader('Content-Type', safeMime);
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Artifact-Sha256', resolved.descriptor.sha256);
    res.setHeader('X-Artifact-Storage', resolved.descriptor.storage);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(resolved.content);
  });

  // ==================== TRANSACTIONAL OUTBOX & STATE-TRANSITION ACTION RULES ====================
  app.get('/api/v1/events/outbox', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const limit = Number(req.query.limit ?? 50) || 50;
    const eventType = typeof req.query.eventType === 'string' && req.query.eventType.trim() ? req.query.eventType.trim() : undefined;
    const [sinks, events] = await Promise.all([
      resultDelivery.getEventSinksStatus(),
      resultDelivery.listOutboxEvents(limit, eventType),
    ]);
    h.sendOk(req, res, { sinks, events });
  });

  app.get('/api/v1/events/rules', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    h.sendOk(req, res, await resultDelivery.listRules());
  });

  app.post('/api/v1/events/rules', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const parsed = validateWithZod(stateTransitionRuleCreateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const rule = await resultDelivery.createRule({
      name: parsed.data.name,
      enabled: parsed.data.enabled,
      eventType: parsed.data.eventType,
      jobIdFilter: parsed.data.jobIdFilter ?? null,
      tagFilter: parsed.data.tagFilter ?? null,
      condition: parsed.data.condition ?? null,
      actionType: parsed.data.actionType,
      actionConfig: parsed.data.actionConfig,
    });
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'STATE_RULE_CREATED',
      resourceType: 'state_transition_rule',
      resourceId: rule.id,
      details: { name: rule.name, eventType: rule.eventType, actionType: rule.actionType },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, rule, undefined, 201);
  });

  app.delete('/api/v1/events/rules/:ruleId', h.authenticate, h.requirePermission('jobs:write'), async (req, res) => {
    const deleted = await resultDelivery.deleteRule(routeParam(req, 'ruleId'));
    if (!deleted) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'State transition rule not found');
      return;
    }
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'STATE_RULE_DELETED',
      resourceType: 'state_transition_rule',
      resourceId: routeParam(req, 'ruleId'),
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true, id: routeParam(req, 'ruleId') });
  });
}
