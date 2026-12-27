import crypto from 'node:crypto';
import type { Express } from 'express';
import type { AgentTransportManager } from '../agentTransport.js';
import type { BackupService } from '../backups.js';
import type { ControlPlaneDb } from '../db.js';
import { type JobExecutor, mapAllowedMountRow } from '../executor.js';
import type { KmsService } from '../kms.js';
import { validateAllowedMountPaths, validateContainerImageName } from '../security.js';
import type { TelemetryService } from '../telemetry.js';
import { type AgentTransportStrategy, DEFAULT_SANDBOX_IMAGES } from '../types.js';
import {
  allowedMountCreateSchema,
  allowedMountPatchSchema,
  distributionConfigSchema,
  oidcConfigSchema,
  routeParam,
  sandboxPolicySchema,
  validateWithZod,
  workerQueueConfigSchema,
} from '../validation.js';
import { CRONFORGE_RELEASE_TAG, defaultDistributionConfig } from '../version.js';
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

  app.get('/api/v1/security/overview', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const [
      mountRows,
      oidc,
      workerQueue,
      sandboxPolicy,
      agents,
      enrollmentTokens,
      agentTransportStatus,
      agentSigningKey,
      agentMtlsPolicy,
      migrations,
      kmsKeys,
      backupsList,
      distribution,
    ] = await Promise.all([
      store.repos.security.listAllowedMounts(),
      store.getSetting('oidc', {}),
      agentTransport.getWorkerConfig(),
      store.getSetting('sandbox_policy', {
        defaultIsolation: 'local',
        defaultImages: { ...DEFAULT_SANDBOX_IMAGES },
        defaultMemoryMb: 256,
        defaultCpuLimit: 0.5,
        defaultNetworkMode: 'none',
        allowFallbackToLocal: true,
      }),
      agentTransport.listAgents(),
      agentTransport.listEnrollmentTokens(),
      agentTransport.getStatus(),
      agentTransport.ed25519.getPublicKeyInfo(),
      agentTransport.getMtlsPolicy(),
      store.repos.operations.getMigrationStatus(),
      kms.listKeys(),
      backups.listBackups(),
      store.getSetting('distribution', defaultDistributionConfig()),
    ]);

    h.sendOk(req, res, {
      oidc,
      workerQueue,
      sandboxPolicy,
      containerRuntime: executor.detectContainerRuntime(true),
      allowedMounts: mountRows.map(mapAllowedMountRow),
      agents,
      enrollmentTokens,
      agentTransportStatus,
      agentSigningKey,
      agentMtlsPolicy,
      telemetry: telemetry.getConfig(),
      migrations,
      kmsKeys,
      backups: backupsList,
      kmsMode: store.kmsConfig.isEphemeralDevKey ? 'ephemeral-dev' : 'env-master-key',
      distribution,
    });
  });

  app.get('/api/v1/security/distribution', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    h.sendOk(req, res, await store.getSetting('distribution', defaultDistributionConfig()));
  });

  app.put('/api/v1/security/distribution', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(distributionConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const rawRepo = parsed.data.githubRepo;
    const releaseTag = parsed.data.releaseTag.replace(/[^a-zA-Z0-9._-]/g, '') || CRONFORGE_RELEASE_TAG;
    const dockerImage = parsed.data.dockerImage ?? `ghcr.io/${rawRepo.toLowerCase()}:latest`;
    const cfg = {
      githubRepo: rawRepo,
      releaseTag,
      dockerImage,
      defaultControlPlanePort: parsed.data.defaultControlPlanePort,
      defaultInstallMode: parsed.data.defaultInstallMode,
    };
    await store.setSetting('distribution', cfg);
    await store.appendAudit({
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

  app.put('/api/v1/security/oidc', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(oidcConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const cfg = parsed.data;
    await store.setSetting('oidc', cfg);
    await store.appendAudit({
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

  app.put('/api/v1/security/worker-queue', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(workerQueueConfigSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const cfg = {
      ...parsed.data,
      agentTransport: parsed.data.agentTransport as AgentTransportStrategy,
    };
    await store.setSetting('worker_queue', cfg);
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'WORKER_QUEUE_UPDATED',
      resourceType: 'security',
      resourceId: 'worker_queue',
      details: cfg,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { config: cfg, transportStatus: await agentTransport.getStatus() });
  });

  app.post('/api/v1/security/transport/probe', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    const overrideUrl = req.body?.natsUrl ? String(req.body.natsUrl) : undefined;
    const [probe, transportStatus] = await Promise.all([
      agentTransport.probeNatsConnection(overrideUrl),
      agentTransport.getStatus(),
    ]);
    h.sendOk(req, res, { probe, transportStatus });
  });

  app.put('/api/v1/security/sandbox-policy', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(sandboxPolicySchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const body = parsed.data;
    try {
      const bashImg = validateContainerImageName(body.defaultImages?.bash ?? DEFAULT_SANDBOX_IMAGES.bash);
      const pyImg = validateContainerImageName(body.defaultImages?.python3 ?? DEFAULT_SANDBOX_IMAGES.python3);
      const nodeImg = validateContainerImageName(body.defaultImages?.node ?? DEFAULT_SANDBOX_IMAGES.node);
      const pwshImg = validateContainerImageName(body.defaultImages?.powershell ?? DEFAULT_SANDBOX_IMAGES.powershell);
      const policy = {
        defaultIsolation: body.defaultIsolation,
        defaultImages: { bash: bashImg, python3: pyImg, node: nodeImg, powershell: pwshImg },
        defaultMemoryMb: body.defaultMemoryMb,
        defaultCpuLimit: body.defaultCpuLimit,
        defaultNetworkMode: body.defaultNetworkMode,
        allowFallbackToLocal: body.allowFallbackToLocal,
      };
      await store.setSetting('sandbox_policy', policy);
      await store.appendAudit({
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
  app.get('/api/v1/security/mounts', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    const rows = await store.repos.security.listAllowedMounts();
    h.sendOk(req, res, rows.map(mapAllowedMountRow));
  });

  app.post('/api/v1/security/mounts', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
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
    const now = new Date();
    await store.repos.security.createAllowedMount({
      id,
      name,
      hostPath: validated.hostPath,
      containerPath: validated.containerPath,
      accessMode,
      description,
      enabled: 1,
      createdBy: req.actor!.email,
      createdAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ALLOWED_MOUNT_CREATED',
      resourceType: 'allowed_mount',
      resourceId: id,
      details: { name, hostPath: validated.hostPath, containerPath: validated.containerPath, accessMode },
      ipAddress: req.ip,
    });

    const created = await store.repos.security.getAllowedMountById(id);
    h.sendOk(req, res, mapAllowedMountRow(created!), undefined, 201);
  });

  app.patch('/api/v1/security/mounts/:mountId', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const parsed = validateWithZod(allowedMountPatchSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const mountId = routeParam(req, 'mountId');
    const existing = await store.repos.security.getAllowedMountById(mountId);
    if (!existing) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Mount not found');
      return;
    }
    const enabled = parsed.data.enabled !== undefined ? (parsed.data.enabled ? 1 : 0) : existing.enabled;
    const accessMode = parsed.data.accessMode ?? existing.accessMode;
    await store.repos.security.updateAllowedMount(mountId, { enabled, accessMode });
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ALLOWED_MOUNT_UPDATED',
      resourceType: 'allowed_mount',
      resourceId: mountId,
      details: { enabled: Boolean(enabled), accessMode },
      ipAddress: req.ip,
    });
    const updated = await store.repos.security.getAllowedMountById(mountId);
    h.sendOk(req, res, mapAllowedMountRow(updated!));
  });

  app.delete('/api/v1/security/mounts/:mountId', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const mountId = routeParam(req, 'mountId');
    const deleted = await store.repos.security.deleteAllowedMount(mountId);
    if (!deleted) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Mount not found');
      return;
    }
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ALLOWED_MOUNT_DELETED',
      resourceType: 'allowed_mount',
      resourceId: mountId,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true });
  });

  app.post('/api/v1/security/kms/rotate', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    try {
      const result = await kms.rotateKeys({ id: req.actor!.id, email: req.actor!.email, ip: req.ip });
      h.sendOk(req, res, result);
    } catch (err) {
      h.sendErr(req, res, 500, 'KMS_ROTATION_FAILED', err instanceof Error ? err.message : 'KMS rotation failed');
    }
  });

  app.post('/api/v1/security/backups', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const label = String(req.body?.label ?? '').trim();
    const summary = await backups.createSnapshot(label, { id: req.actor!.id, email: req.actor!.email, ip: req.ip });
    h.sendOk(req, res, summary, undefined, 201);
  });

  app.post('/api/v1/security/backups/:backupId/verify', h.authenticate, h.requirePermission('security:read'), async (req, res) => {
    try {
      const verification = await backups.verifySnapshot(routeParam(req, 'backupId'));
      h.sendOk(req, res, verification);
    } catch (err) {
      h.sendErr(req, res, 404, 'NOT_FOUND', err instanceof Error ? err.message : 'Verification failed');
    }
  });
}
