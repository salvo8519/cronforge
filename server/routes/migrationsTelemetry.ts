import type { Express } from 'express';
import type { ControlPlaneDb } from '../db.js';
import { loadMigrationFiles, runMigrations } from '../db/migrate.js';
import { assertSafeOutboundUrl } from '../security.js';
import type { TelemetryService } from '../telemetry.js';
import {
  distributionConfigSchema,
  getRegisteredDomainModels,
  migrationRollbackSchema,
  oidcConfigSchema,
  retentionPolicySchema,
  routeParam,
  sandboxPolicySchema,
  telemetryConfigSchema,
  validateWithZod,
  workerQueueConfigSchema,
} from '../validation.js';
import type { XcomService } from '../xcom.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export function registerMigrationsTelemetryAndXcomRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    xcom: XcomService;
    telemetry: TelemetryService;
  },
  h: RouteHelpers
): void {
  const { store, xcom, telemetry } = deps;

  // ==================== SCHEMA MIGRATIONS & DATA MODEL GOVERNANCE ====================
  app.get('/api/v1/security/migrations', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const [status, repoHealth] = await Promise.all([
      store.repos.operations.getMigrationStatus(),
      store.handle.healthCheck(),
    ]);
    const pgPlan = loadMigrationFiles().map((m) => ({
      version: m.version,
      name: m.name,
      statementCount: m.sql
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0).length,
      checksumSha256: m.checksumSha256,
    }));

    h.sendOk(req, res, {
      status,
      repository: repoHealth,
      registeredModels: getRegisteredDomainModels(),
      postgresPlan: pgPlan,
    });
  });

  app.post('/api/v1/security/migrations/verify', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const status = await store.repos.operations.getMigrationStatus();
    const mismatches = status.applied
      .filter((a) => !a.checksumValid)
      .map((a) => ({ version: a.version, name: a.name, storedChecksum: a.checksumSha256 }));
    const schemaIntegrity = {
      valid: status.integrityOk && status.pendingCount === 0,
      checkedCount: status.applied.length,
      mismatches,
    };

    // Validate persisted system_settings records against their canonical Zod models
    const [oidcVal, workerQueueVal, sandboxVal, distributionVal, retentionVal] = await Promise.all([
      store.getSetting('oidc', {}),
      store.getSetting('worker_queue', {}),
      store.getSetting('sandbox_policy', {}),
      store.getSetting('distribution', {}),
      store.getSetting('retention_policy', {}),
    ]);

    const checks: Array<{ model: string; result: { ok: boolean; message?: string } }> = [
      { model: 'OidcConfig', result: validateWithZod(oidcConfigSchema, oidcVal) },
      { model: 'WorkerQueueConfig', result: validateWithZod(workerQueueConfigSchema, workerQueueVal) },
      { model: 'SandboxPolicy', result: validateWithZod(sandboxPolicySchema, sandboxVal) },
      { model: 'DistributionConfig', result: validateWithZod(distributionConfigSchema, distributionVal) },
      { model: 'RetentionPolicy', result: validateWithZod(retentionPolicySchema, retentionVal) },
      { model: 'TelemetryConfig', result: validateWithZod(telemetryConfigSchema, telemetry.getConfig()) },
    ];

    const modelChecks = checks.map((c) => ({
      model: c.model,
      valid: c.result.ok,
      error: c.result.ok ? null : (c.result.message ?? 'Validation error'),
    }));

    const allModelsValid = modelChecks.every((m) => m.valid);
    h.sendOk(req, res, {
      valid: schemaIntegrity.valid && allModelsValid,
      schemaIntegrity,
      modelChecks,
      registeredModelCount: getRegisteredDomainModels().length,
    });
  });

  app.post('/api/v1/security/migrations/rollback', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(migrationRollbackSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    h.sendErr(
      req,
      res,
      400,
      'MIGRATION_ROLLBACK_UNSUPPORTED',
      'PostgreSQL 18 Drizzle migrations are forward-only; create a new corrective migration instead of rolling back.'
    );
  });

  app.post('/api/v1/security/migrations/apply', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    try {
      const result = await runMigrations(store.handle);
      const appliedVersions = result.applied.map((a) => a.version);
      const status = await store.repos.operations.getMigrationStatus();
      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'SCHEMA_MIGRATIONS_APPLIED',
        resourceType: 'database',
        resourceId: `v${status.currentVersion}`,
        details: { appliedVersions },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, {
        appliedVersions,
        appliedPostgresVersions: appliedVersions,
        status,
      });
    } catch (err) {
      h.sendErr(req, res, 400, 'MIGRATION_APPLY_FAILED', err instanceof Error ? err.message : 'Apply failed');
    }
  });

  // ==================== OPENTELEMETRY DISTRIBUTED TRACING ====================
  app.get('/api/v1/security/telemetry', h.authenticate, h.requirePermission('security:read'), (req, res) => {
    const limit = Math.min(80, Math.max(1, Number(req.query.limit ?? 25)));
    h.sendOk(req, res, {
      ...telemetry.getStatus(),
      recentSpans: telemetry.getRecentSpans(limit),
    });
  });

  app.put('/api/v1/security/telemetry', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(telemetryConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    if (parsed.data.otlpEndpoint) {
      try {
        await assertSafeOutboundUrl(parsed.data.otlpEndpoint);
      } catch (err) {
        h.sendErr(
          req,
          res,
          400,
          'INVALID_OTLP_ENDPOINT',
          err instanceof Error ? err.message : 'OTLP endpoint blocked by outbound safety policy'
        );
        return;
      }
    }

    const updated = await telemetry.updateConfig(parsed.data);
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'TELEMETRY_CONFIG_UPDATED',
      resourceType: 'telemetry',
      resourceId: 'otel',
      details: {
        enabled: updated.enabled,
        serviceName: updated.serviceName,
        sampleRate: updated.sampleRate,
        hasEndpoint: Boolean(updated.otlpEndpoint),
      },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, {
      ...telemetry.getStatus(),
      recentSpans: telemetry.getRecentSpans(20),
    });
  });

  app.post('/api/v1/security/telemetry/test', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const result = await telemetry.sendTestSpan();
    h.sendOk(req, res, result);
  });

  // ==================== WORKFLOW DAG XCOM (TYPED ARTIFACTS) ====================
  app.get('/api/v1/workflows/:workflowRunId/xcom', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const items = await xcom.listByWorkflow(routeParam(req, 'workflowRunId'));
    h.sendOk(req, res, items, { total: items.length });
  });

  app.get('/api/v1/runs/:runId/xcom', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    const items = await xcom.listByRun(routeParam(req, 'runId'));
    h.sendOk(req, res, items, { total: items.length });
  });
}
