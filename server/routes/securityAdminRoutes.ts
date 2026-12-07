import crypto from 'node:crypto';
import type { Express } from 'express';
import type { AgentTransportManager } from '../agentTransport.js';
import type { BackupService } from '../backups.js';
import type { ControlPlaneDb } from '../db.js';
import { type JobExecutor, mapAllowedMountRow } from '../executor.js';
import type { KmsService } from '../kms.js';
import { validateAllowedMountPaths, validateContainerImageName } from '../security.js';
import type { TelemetryService } from '../telemetry.js';
import type { AgentTransportStrategy } from '../types.js';
import {
  allowedMountCreateSchema,
  allowedMountPatchSchema,
  distributionConfigSchema,
  oidcConfigSchema,
  sandboxPolicySchema,
  validateWithZod,
  workerQueueConfigSchema,
} from '../validation.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export function registerSecurityAdminRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    executor: JobExecutor;
    agentTransport: AgentTransportManager;
    telemetry: TelemetryService;
    kms: KmsService;
    backups: BackupService;
  },
  h: RouteHelpers
): void {
  const { store, executor, agentTransport, telemetry, kms, backups } = deps;

  app.get('/api/v1/security/overview', h.authenticate, h.requirePermission('security:read'), (req, res) => {
    const mountRows = store.db.prepare('SELECT * FROM allowed_mounts ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    h.sendOk(req, res, {
      oidc: store.getSetting('oidc', {}),
      workerQueue: agentTransport.getWorkerConfig(),
      sandboxPolicy: store.getSetting('sandbox_policy', {
        defaultIsolation: 'local',
        defaultImages: {
          bash: 'alpine:3.20',
          python3: 'python:3.12-slim',
          node: 'node:22-slim',
          powershell: 'mcr.microsoft.com/powershell:lts-alpine-3.20',
        },
        defaultMemoryMb: 256,
        defaultCpuLimit: 0.5,
        defaultNetworkMode: 'none',
        allowFallbackToLocal: true,
      }),
      containerRuntime: executor.detectContainerRuntime(true),
      allowedMounts: mountRows.map(mapAllowedMountRow),
      agents: agentTransport.listAgents(),
      enrollmentTokens: agentTransport.listEnrollmentTokens(),
      agentTransportStatus: agentTransport.getStatus(),
      agentSigningKey: agentTransport.ed25519.getPublicKeyInfo(),
      agentMtlsPolicy: agentTransport.getMtlsPolicy(),
      telemetry: telemetry.getConfig(),
      migrations: store.migrations.getStatus(store.db, store.adapter.dialect),
      kmsKeys: kms.listKeys(),
      backups: backups.listBackups(),
      kmsMode: store.kmsConfig.isEphemeralDevKey ? 'ephemeral-dev' : 'env-master-key',
      distribution: store.getSetting('distribution', {
        githubRepo: 'cronforge/cronforge',
        releaseTag: 'v1.1.0',
        dockerImage: 'ghcr.io/cronforge/cronforge:latest',
        defaultControlPlanePort: 3000,
        defaultInstallMode: 'full',
      }),
    });
  });

  app.get('/api/v1/security/distribution', h.authenticate, h.requirePermission('security:read'), (req, res) => {
    h.sendOk(
      req,
      res,
      store.getSetting('distribution', {
        githubRepo: 'cronforge/cronforge',
        releaseTag: 'v1.1.0',
        dockerImage: 'ghcr.io/cronforge/cronforge:latest',
        defaultControlPlanePort: 3000,
        defaultInstallMode: 'full',
      })
    );
  });

  app.put('/api/v1/security/distribution', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(distributionConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const rawRepo = parsed.data.githubRepo;
    const releaseTag = parsed.data.releaseTag.replace(/[^a-zA-Z0-9._-]/g, '') || 'v1.1.0';
    const dockerImage = parsed.data.dockerImage ?? `ghcr.io/${rawRepo.toLowerCase()}:latest`;
    const cfg = {
      githubRepo: rawRepo,
      releaseTag,
      dockerImage,
      defaultControlPlanePort: parsed.data.defaultControlPlanePort,
      defaultInstallMode: parsed.data.defaultInstallMode,
    };
    store.setSetting('distribution', cfg);
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'DISTRIBUTION_CONFIG_UPDATED',
      resourceType: 'security',
      resourceId: 'distribution',
      details: cfg,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, cfg);
  });

  app.put('/api/v1/security/oidc', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(oidcConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const cfg = parsed.data;
    store.setSetting('oidc', cfg);
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'OIDC_CONFIG_UPDATED',
      resourceType: 'security',
      resourceId: 'oidc',
      details: { enabled: cfg.enabled, issuerUrl: cfg.issuerUrl },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, cfg);
  });

  app.put('/api/v1/security/worker-queue', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(workerQueueConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const cfg = {
      ...parsed.data,
      agentTransport: parsed.data.agentTransport as AgentTransportStrategy,
    };
    store.setSetting('worker_queue', cfg);
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'WORKER_QUEUE_UPDATED',
      resourceType: 'security',
      resourceId: 'worker_queue',
      details: cfg,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { config: cfg, transportStatus: agentTransport.getStatus() });
  });

  app.post('/api/v1/security/transport/probe', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const overrideUrl = req.body?.natsUrl ? String(req.body.natsUrl) : undefined;
    const probe = await agentTransport.probeNatsConnection(overrideUrl);
    h.sendOk(req, res, {
      probe,
      transportStatus: agentTransport.getStatus(),
    });
  });

  app.put('/api/v1/security/sandbox-policy', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(sandboxPolicySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const body = parsed.data;
    try {
      const bashImg = validateContainerImageName(body.defaultImages?.bash ?? 'alpine:3.20');
      const pyImg = validateContainerImageName(body.defaultImages?.python3 ?? 'python:3.12-slim');
      const nodeImg = validateContainerImageName(body.defaultImages?.node ?? 'node:22-slim');
      const pwshImg = validateContainerImageName(
        body.defaultImages?.powershell ?? 'mcr.microsoft.com/powershell:lts-alpine-3.20'
      );
      const policy = {
        defaultIsolation: body.defaultIsolation,
        defaultImages: { bash: bashImg, python3: pyImg, node: nodeImg, powershell: pwshImg },
        defaultMemoryMb: body.defaultMemoryMb,
        defaultCpuLimit: body.defaultCpuLimit,
        defaultNetworkMode: body.defaultNetworkMode,
        allowFallbackToLocal: body.allowFallbackToLocal,
      };
      store.setSetting('sandbox_policy', policy);
      store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'SANDBOX_POLICY_UPDATED',
        resourceType: 'security',
        resourceId: 'sandbox_policy',
        details: policy,
        ipAddress: req.ip,
      });
      h.sendOk(req, res, policy);
    } catch (err) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid sandbox policy');
    }
  });

  // Allowlisted Host Mounts CRUD
  app.get('/api/v1/security/mounts', h.authenticate, h.requirePermission('jobs:read'), (req, res) => {
    const rows = store.db.prepare('SELECT * FROM allowed_mounts ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    h.sendOk(req, res, rows.map(mapAllowedMountRow));
  });

  app.post('/api/v1/security/mounts', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(allowedMountCreateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const { name, hostPath: rawHostPath, containerPath: rawContainerPath, accessMode } = parsed.data;
    const description = parsed.data.description ?? '';

    let validated: { hostPath: string; containerPath: string };
    try {
      validated = validateAllowedMountPaths(rawHostPath, rawContainerPath);
    } catch (err) {
      h.sendErr(req, res, 400, 'INVALID_MOUNT_PATH', err instanceof Error ? err.message : 'Invalid mount path');
      return;
    }

    const id = `mnt_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO allowed_mounts (id, name, host_path, container_path, access_mode, description, enabled, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, name, validated.hostPath, validated.containerPath, accessMode, description, req.actor!.email, now);

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ALLOWED_MOUNT_CREATED',
      resourceType: 'allowed_mount',
      resourceId: id,
      details: { name, hostPath: validated.hostPath, containerPath: validated.containerPath, accessMode },
      ipAddress: req.ip,
    });

    const created = store.db.prepare('SELECT * FROM allowed_mounts WHERE id = ?').get(id) as Record<string, unknown>;
    h.sendOk(req, res, mapAllowedMountRow(created), undefined, 201);
  });

  app.patch('/api/v1/security/mounts/:mountId', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const parsed = validateWithZod(allowedMountPatchSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const existing = store.db.prepare('SELECT * FROM allowed_mounts WHERE id = ?').get(req.params.mountId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Mount not found');
      return;
    }
    const enabled = parsed.data.enabled !== undefined ? (parsed.data.enabled ? 1 : 0) : Number(existing.enabled);
    const accessMode = parsed.data.accessMode ?? String(existing.access_mode);
    store.db
      .prepare('UPDATE allowed_mounts SET enabled = ?, access_mode = ? WHERE id = ?')
      .run(enabled, accessMode, req.params.mountId);
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ALLOWED_MOUNT_UPDATED',
      resourceType: 'allowed_mount',
      resourceId: req.params.mountId,
      details: { enabled: Boolean(enabled), accessMode },
      ipAddress: req.ip,
    });
    const updated = store.db.prepare('SELECT * FROM allowed_mounts WHERE id = ?').get(req.params.mountId) as Record<string, unknown>;
    h.sendOk(req, res, mapAllowedMountRow(updated));
  });

  app.delete('/api/v1/security/mounts/:mountId', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const resDel = store.db.prepare('DELETE FROM allowed_mounts WHERE id = ?').run(req.params.mountId);
    if (Number(resDel.changes) === 0) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Mount not found');
      return;
    }
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ALLOWED_MOUNT_DELETED',
      resourceType: 'allowed_mount',
      resourceId: req.params.mountId,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true });
  });

  app.post('/api/v1/security/kms/rotate', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    try {
      const result = kms.rotateKeys({ id: req.actor!.id, email: req.actor!.email, ip: req.ip });
      h.sendOk(req, res, result);
    } catch (err) {
      h.sendErr(req, res, 500, 'KMS_ROTATION_FAILED', err instanceof Error ? err.message : 'KMS rotation failed');
    }
  });

  app.post('/api/v1/security/backups', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const label = String(req.body?.label ?? '').trim();
    const summary = backups.createSnapshot(label, { id: req.actor!.id, email: req.actor!.email, ip: req.ip });
    h.sendOk(req, res, summary, undefined, 201);
  });

  app.post('/api/v1/security/backups/:backupId/verify', h.authenticate, h.requirePermission('security:read'), (req, res) => {
    try {
      const verification = backups.verifySnapshot(req.params.backupId);
      h.sendOk(req, res, verification);
    } catch (err) {
      h.sendErr(req, res, 404, 'NOT_FOUND', err instanceof Error ? err.message : 'Verification failed');
    }
  });
}
