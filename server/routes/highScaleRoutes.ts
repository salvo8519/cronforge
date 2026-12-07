import type { Express } from 'express';
import type { ControlPlaneDb } from '../db.js';
import type { JobExecutor } from '../executor.js';
import type { GarageStorageService } from '../garageStorage.js';
import type { JetStreamMeshService } from '../jetstream.js';
import type { RunLogBatcher } from '../logBatcher.js';
import { garageStorageConfigSchema, validateWithZod, routeParam } from '../validation.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export function registerHighScaleRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    garage: GarageStorageService;
    logBatcher: RunLogBatcher;
    jetstream: JetStreamMeshService;
    executor: JobExecutor;
  },
  h: RouteHelpers
): void {
  const { store, garage, logBatcher, jetstream, executor } = deps;

  // ==================== GARAGE (DEUXFLEURS) S3 OBJECT STORAGE ====================
  app.get('/api/v1/security/garage', h.authenticate, h.requirePermission('security:read'), (req, res) => {
    h.sendOk(req, res, {
      config: garage.getPublicConfig(),
      ready: garage.isReady(),
      metrics: garage.getMetrics(),
      logBatcher: logBatcher.getStats(),
    });
  });

  app.put('/api/v1/security/garage', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(garageStorageConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    try {
      const updated = garage.updateConfig(parsed.data);
      store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'GARAGE_STORAGE_CONFIG_UPDATED',
        resourceType: 'storage',
        resourceId: updated.bucket,
        details: {
          enabled: updated.enabled,
          endpoint: updated.endpoint,
          region: updated.region,
          bucket: updated.bucket,
          forcePathStyle: updated.forcePathStyle,
          offloadLineThreshold: updated.offloadLineThreshold,
        },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, {
        config: updated,
        ready: garage.isReady(),
        metrics: garage.getMetrics(),
        logBatcher: logBatcher.getStats(),
      });
    } catch (err) {
      h.sendErr(req, res, 400, 'INVALID_GARAGE_CONFIG', err instanceof Error ? err.message : 'Invalid Garage config');
    }
  });

  app.post('/api/v1/security/garage/test', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    try {
      const result = await garage.testConnection();
      h.sendOk(req, res, result);
    } catch (err) {
      h.sendErr(req, res, 500, 'GARAGE_TEST_FAILED', err instanceof Error ? err.message : 'Garage probe failed');
    }
  });

  // ==================== NATS JETSTREAM & PROCESS ROLE TOPOLOGY ====================
  app.get('/api/v1/security/jetstream', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    try {
      const status = await jetstream.getStatus();
      h.sendOk(req, res, status);
    } catch (err) {
      h.sendErr(req, res, 500, 'JETSTREAM_STATUS_FAILED', err instanceof Error ? err.message : 'JetStream status failed');
    }
  });

  app.post(
    '/api/v1/security/jetstream/ensure-streams',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      try {
        const overrideUrl =
          typeof req.body?.natsUrl === 'string' && req.body.natsUrl.trim() ? req.body.natsUrl.trim() : undefined;
        await jetstream.connectIfEnabled(overrideUrl);
        const status = await jetstream.getStatus();
        h.sendOk(req, res, status);
      } catch (err) {
        h.sendErr(req, res, 500, 'JETSTREAM_CONNECT_FAILED', err instanceof Error ? err.message : 'JetStream error');
      }
    }
  );

  // ==================== FULL RUN LOG DOWNLOAD (GARAGE S3 OR DB) ====================
  app.get('/api/v1/runs/:runId/logs/download', h.authenticate, h.requirePermission('runs:read'), async (req, res) => {
    try {
      const run = executor.getRunById(routeParam(req, 'runId'));
      if (!run) {
        h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
        return;
      }

      await logBatcher.flush();

      let lines: Array<{ ts: string; stream: string; line: string }> = [];
      if (run.logStorageBackend === 'garage' && run.logObjectKey && garage.isReady()) {
        try {
          const archived = await garage.getGzippedRunLogs(run.logObjectKey);
          lines = archived.map((l) => ({ ts: l.ts, stream: l.stream, line: l.line }));
        } catch {
          // fallback to DB tail if Garage temporarily unreachable
        }
      }

      if (lines.length === 0) {
        const dbRows = store.db
          .prepare('SELECT ts, stream, line FROM job_run_logs WHERE run_id = ? ORDER BY id ASC')
          .all(run.id) as Array<{ ts: string; stream: string; line: string }>;
        lines = dbRows;
      }

      const safeFileName = run.id.replace(/[^a-zA-Z0-9._-]/g, '_');
      const body = lines.map((l) => `[${l.ts}] [${l.stream.toUpperCase()}] ${l.line}`).join('\n') + '\n';
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="cronforge-${safeFileName}.log"`);
      res.status(200).send(body);
    } catch (err) {
      h.sendErr(req, res, 500, 'LOG_DOWNLOAD_FAILED', err instanceof Error ? err.message : 'Failed to download logs');
    }
  });
}
