import type { Express } from 'express';
import type { BackupService } from '../backups.js';
import type { ClusterLeaderCoordinator } from '../clusterLeader.js';
import { generateSecureToken, sha256Hex } from '../crypto.js';
import type { ControlPlaneDb } from '../db.js';
import type { JobExecutor } from '../executor.js';
import type { RetentionService } from '../retention.js';
import type { CronScheduler } from '../scheduler.js';
import type { SecurityEndpointsConfig } from '../types.js';
import { retentionPolicySchema, routeParam, securityEndpointsSchema, validateWithZod } from '../validation.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export const DEFAULT_SECURITY_ENDPOINTS: SecurityEndpointsConfig = {
  protectMetrics: false,
  protectApiDocs: false,
  allowLocalhostMetricsWithoutToken: true,
  metricsTokenHash: null,
  metricsTokenPrefix: null,
};

export function registerGovernanceAndHaRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    backups: BackupService;
    retention: RetentionService;
    leader: ClusterLeaderCoordinator;
    executor: JobExecutor;
    scheduler: CronScheduler;
  },
  h: RouteHelpers
): void {
  const { store, backups, retention, leader, executor, scheduler } = deps;

  // ==================== DATA RETENTION POLICY & MANUAL PRUNE ====================
  app.get('/api/v1/security/retention', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const [policy, lastReport] = await Promise.all([retention.getPolicy(), retention.getLastReport()]);
    h.sendOk(req, res, { policy, lastReport });
  });

  app.put('/api/v1/security/retention', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(retentionPolicySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const updated = await retention.updatePolicy(parsed.data, {
      id: req.actor!.id,
      email: req.actor!.email,
      ip: req.ip,
    });
    const lastReport = await retention.getLastReport();
    h.sendOk(req, res, { policy: updated, lastReport });
  });

  app.post('/api/v1/security/retention/prune', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const report = await retention.runPrune(
      { id: req.actor!.id, email: req.actor!.email, ip: req.ip },
      { force: true }
    );
    h.sendOk(req, res, report);
  });

  // ==================== TRANSACTIONAL BACKUP RESTORE ====================
  app.post(
    '/api/v1/security/backups/:backupId/restore',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      try {
        const result = await backups.restoreSnapshot(routeParam(req, 'backupId'), {
          id: req.actor!.id,
          email: req.actor!.email,
          ip: req.ip,
        });
        await scheduler.recomputeNextRuns();
        h.sendOk(req, res, result);
      } catch (err) {
        h.sendErr(
          req,
          res,
          400,
          'BACKUP_RESTORE_FAILED',
          err instanceof Error ? err.message : 'Failed to restore backup snapshot'
        );
      }
    }
  );

  // ==================== CLUSTER HA, POSTGRESQL 18 & SRE WATCHDOG ====================
  app.get('/api/v1/security/cluster', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const [dbHealth, lease, distributedLocks] = await Promise.all([
      store.handle.healthCheck(),
      leader.getStatus(),
      store.repos.jobs.listActiveJobLocks(),
    ]);
    h.sendOk(req, res, {
      activeDialect: 'postgres',
      postgres: {
        configured: true,
        connected: dbHealth.ok,
        driver: dbHealth.driver,
        serverVersion: dbHealth.serverVersion,
        latencyMs: dbHealth.latencyMs,
        appliedMigrations: dbHealth.appliedMigrations,
        error: dbHealth.error ?? null,
      },
      leaderElection: lease,
      activeLocalLocks: executor.getActiveLocks().length,
      activeDistributedLocks: distributedLocks.length,
    });
  });

  app.post(
    '/api/v1/security/sre/reap-leases',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      const reaped = await executor.reapExpiredRemoteLeases();
      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'SRE_LEASE_WATCHDOG_SWEEP',
        resourceType: 'cluster',
        resourceId: 'lease-watchdog',
        details: { reaped },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, { reaped, sweptAt: new Date().toISOString() });
    }
  );

  // ==================== ENDPOINT HARDENING (/metrics & /api/docs) ====================
  app.get('/api/v1/security/endpoints', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const cfg = await store.getSetting<SecurityEndpointsConfig>('security_endpoints', DEFAULT_SECURITY_ENDPOINTS);
    h.sendOk(req, res, {
      protectMetrics: Boolean(cfg.protectMetrics),
      protectApiDocs: Boolean(cfg.protectApiDocs),
      allowLocalhostMetricsWithoutToken: cfg.allowLocalhostMetricsWithoutToken !== false,
      metricsTokenConfigured: Boolean(cfg.metricsTokenHash),
      metricsTokenPrefix: cfg.metricsTokenPrefix ?? null,
    });
  });

  app.put('/api/v1/security/endpoints', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(securityEndpointsSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const current = await store.getSetting<SecurityEndpointsConfig>('security_endpoints', DEFAULT_SECURITY_ENDPOINTS);
    let rawMetricsTokenOnce: string | null = null;
    let metricsTokenHash = current.metricsTokenHash ?? null;
    let metricsTokenPrefix = current.metricsTokenPrefix ?? null;

    if (parsed.data.rotateMetricsToken || (parsed.data.protectMetrics && !metricsTokenHash)) {
      rawMetricsTokenOnce = `cf_metrics_${generateSecureToken(24)}`;
      metricsTokenHash = sha256Hex(rawMetricsTokenOnce);
      metricsTokenPrefix = rawMetricsTokenOnce.slice(0, 18);
    }

    const next: SecurityEndpointsConfig = {
      protectMetrics:
        typeof parsed.data.protectMetrics === 'boolean' ? parsed.data.protectMetrics : current.protectMetrics,
      protectApiDocs:
        typeof parsed.data.protectApiDocs === 'boolean' ? parsed.data.protectApiDocs : current.protectApiDocs,
      allowLocalhostMetricsWithoutToken:
        typeof parsed.data.allowLocalhostMetricsWithoutToken === 'boolean'
          ? parsed.data.allowLocalhostMetricsWithoutToken
          : current.allowLocalhostMetricsWithoutToken,
      metricsTokenHash,
      metricsTokenPrefix,
    };

    await store.setSetting('security_endpoints', next);
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'SECURITY_ENDPOINTS_UPDATED',
      resourceType: 'security',
      resourceId: 'endpoints',
      details: {
        protectMetrics: next.protectMetrics,
        protectApiDocs: next.protectApiDocs,
        allowLocalhostMetricsWithoutToken: next.allowLocalhostMetricsWithoutToken,
        tokenRotated: Boolean(rawMetricsTokenOnce),
      },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, {
      protectMetrics: next.protectMetrics,
      protectApiDocs: next.protectApiDocs,
      allowLocalhostMetricsWithoutToken: next.allowLocalhostMetricsWithoutToken,
      metricsTokenConfigured: Boolean(next.metricsTokenHash),
      metricsTokenPrefix: next.metricsTokenPrefix,
      rawMetricsTokenOnce,
    });
  });
}
