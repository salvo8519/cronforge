import type { Express } from 'express';
import type { ControlPlaneDb } from '../db.js';
import { assertSafeOutboundUrl } from '../security.js';
import type { TelemetryService } from '../telemetry.js';
import {
  distributionConfigSchema,
  getRegisteredDomainModels,
  migrationRollbackSchema,
  oidcConfigSchema,
  retentionPolicySchema,
  sandboxPolicySchema,
  telemetryConfigSchema,
  validateWithZod,
  workerQueueConfigSchema,
  routeParam,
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
    const status = store.migrations.getStatus(store.db, store.adapter.dialect);
    const repoHealth = await store.repository.healthCheck();
    const pgPlan = store.migrations.getPostgresMigrationPlan().map((m) => ({
      version: m.version,
      name: m.name,
      statementCount: m.statements.length,
      checksumSha256: m.checksumSha256,
    }));

    h.sendOk(req, res, {
      status,
      repository: repoHealth,
      registeredModels: getRegisteredDomainModels(),
      postgresPlan: pgPlan,
    });
  });

  app.post('/api/v1/security/migrations/verify', h.authenticate, h.requirePermission('security:read'), (req, res) => {
    const schemaIntegrity = store.migrations.verifyIntegrity(store.db, store.adapter.dialect);

    // Validate persisted system_settings records against their canonical Zod models
    const modelChecks: Array<{ model: string; valid: boolean; error: string | null }> = [];
    const checks: Array<{ key: string; model: string; check: () => { ok: boolean; message?: string } }> = [
      {
        key: 'oidc',
        model: 'OidcConfig',
        check: () => validateWithZod(oidcConfigSchema, store.getSetting('oidc', {})),
      },
      {
        key: 'worker_queue',
        model: 'WorkerQueueConfig',
        check: () => validateWithZod(workerQueueConfigSchema, store.getSetting('worker_queue', {})),
      },
      {
        key: 'sandbox_policy',
        model: 'SandboxPolicy',
        check: () => validateWithZod(sandboxPolicySchema, store.getSetting('sandbox_policy', {})),
      },
      {
        key: 'distribution',
        model: 'DistributionConfig',
        check: () => validateWithZod(distributionConfigSchema, store.getSetting('distribution', {})),
      },
      {
        key: 'retention_policy',
        model: 'RetentionPolicy',
        check: () => validateWithZod(retentionPolicySchema, store.getSetting('retention_policy', {})),
      },
      {
        key: 'telemetry_config',
        model: 'TelemetryConfig',
        check: () => validateWithZod(telemetryConfigSchema, telemetry.getConfig()),
      },
    ];

    for (const c of checks) {
      const result = c.check();
      modelChecks.push({
        model: c.model,
        valid: result.ok,
        error: result.ok ? null : (result.message ?? 'Validation error'),
      });
    }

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

    try {
      const rolled = store.migrations.rollbackLastSqlite(store.db);
      store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'SCHEMA_MIGRATION_ROLLED_BACK',
        resourceType: 'database',
        resourceId: `v${rolled.rolledBackVersion}`,
        details: rolled,
        ipAddress: req.ip,
      });
      h.sendOk(req, res, {
        ...rolled,
        status: store.migrations.getStatus(store.db, store.adapter.dialect),
      });
    } catch (err) {
      h.sendErr(req, res, 400, 'MIGRATION_ROLLBACK_FAILED', err instanceof Error ? err.message : 'Rollback failed');
    }
  });

  app.post('/api/v1/security/migrations/apply', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    try {
      const appliedSqlite = store.migrations.applyPendingSqlite(store.db);
      let appliedPostgres: number[] = [];
      if (store.pgAdapter.isConfigured()) {
        const pgRes = await store.migrations.applyPendingPostgres(store.pgAdapter);
        appliedPostgres = pgRes.appliedVersions;
      }
      store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'SCHEMA_MIGRATIONS_APPLIED',
        resourceType: 'database',
        resourceId: `v${appliedSqlite.currentVersion}`,
        details: { appliedSqlite: appliedSqlite.appliedVersions, appliedPostgres },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, {
        appliedVersions: appliedSqlite.appliedVersions,
        appliedPostgresVersions: appliedPostgres,
        status: store.migrations.getStatus(store.db, store.adapter.dialect),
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

    const updated = telemetry.updateConfig(parsed.data);
    store.appendAudit({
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
  app.get('/api/v1/workflows/:workflowRunId/xcom', h.authenticate, h.requirePermission('runs:read'), (req, res) => {
    const items = xcom.listByWorkflow(routeParam(req, 'workflowRunId'));
    h.sendOk(req, res, items, { total: items.length });
  });

  app.get('/api/v1/runs/:runId/xcom', h.authenticate, h.requirePermission('runs:read'), (req, res) => {
    const items = xcom.listByRun(routeParam(req, 'runId'));
    h.sendOk(req, res, items, { total: items.length });
  });
}
