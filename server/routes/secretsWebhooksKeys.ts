import crypto from 'node:crypto';
import type { Express } from 'express';
import { generateSecureToken, hashPassword, SECRET_MASK_SENTINEL, sha256Hex } from '../crypto.js';
import type { ControlPlaneDb } from '../db.js';
import type { KmsService } from '../kms.js';
import { assertSafeOutboundUrl } from '../security.js';
import { ALL_PERMISSIONS, type Permission } from '../types.js';
import {
  apiKeyCreateSchema,
  createRoleSchema,
  createUserSchema,
  routeParam,
  secretUpsertSchema,
  updateRoleSchema,
  updateUserSchema,
  validateWithZod,
  webhookCreateSchema,
} from '../validation.js';
import { WEBHOOK_EVENTS, type WebhookService } from '../webhooks.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export function registerSecretsWebhooksKeysAndUsersRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    kms: KmsService;
    webhooks: WebhookService;
  },
  h: RouteHelpers
): void {
  const { store, kms, webhooks } = deps;

  // ==================== SECRETS VAULT (AES-256-GCM) ====================
  app.get('/api/v1/secrets', h.authenticate, h.requirePermission('secrets:read'), async (req, res) => {
    const rows = await store.repos.security.listSecrets();
    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: r.id,
        keyName: r.keyName,
        scope: r.scope,
        jobId: r.jobId,
        description: r.description,
        kmsKeyVersion: r.kmsKeyVersion,
        maskedValue: SECRET_MASK_SENTINEL,
        createdBy: r.createdBy,
        updatedAt: r.updatedAt,
      }))
    );
  });

  app.post('/api/v1/secrets', h.authenticate, h.requirePermission('secrets:write'), async (req, res) => {
    const parsed = validateWithZod(secretUpsertSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { keyName, value, scope } = parsed.data;
    const jobId = scope === 'job' && parsed.data.jobId ? parsed.data.jobId : null;
    const description = parsed.data.description ?? '';

    const { ciphertext, keyVersion } = await kms.encrypt(value);
    const now = new Date();
    const { id, created } = await store.repos.security.upsertSecret({
      id: `sec_${crypto.randomBytes(6).toString('hex')}`,
      keyName,
      scope,
      jobId,
      description,
      ciphertext,
      kmsKeyVersion: keyVersion,
      createdBy: req.actor!.email,
      updatedAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: created ? 'SECRET_CREATED' : 'SECRET_ROTATED',
      resourceType: 'secret',
      resourceId: id,
      details: { keyName, scope, kmsKeyVersion: keyVersion },
      ipAddress: req.ip,
    });

    h.sendOk(
      req,
      res,
      {
        id,
        keyName,
        scope,
        jobId,
        description,
        kmsKeyVersion: keyVersion,
        maskedValue: SECRET_MASK_SENTINEL,
        createdBy: req.actor!.email,
        updatedAt: now.toISOString(),
      },
      undefined,
      created ? 201 : 200
    );
  });

  app.delete('/api/v1/secrets/:secretId', h.authenticate, h.requirePermission('secrets:write'), async (req, res) => {
    const secretId = routeParam(req, 'secretId');
    const row = await store.repos.security.getSecretById(secretId);
    if (!row) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Secret not found');
      return;
    }
    await store.repos.security.deleteSecret(secretId);
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'SECRET_DELETED',
      resourceType: 'secret',
      resourceId: secretId,
      details: { keyName: row.keyName },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true });
  });

  // ==================== WEBHOOKS (HMAC-SHA256) ====================
  app.get('/api/v1/webhooks', h.authenticate, h.requirePermission('webhooks:read'), async (req, res) => {
    const [rows, deliveries] = await Promise.all([
      store.repos.operations.listWebhooks(),
      store.repos.operations.listWebhookDeliveries(undefined, 40),
    ]);

    h.sendOk(req, res, {
      availableEvents: WEBHOOK_EVENTS,
      webhooks: rows.map((r) => ({
        id: r.id,
        name: r.name,
        url: r.url,
        events: JSON.parse(r.eventsJson) as string[],
        enabled: Boolean(r.enabled),
        kmsKeyVersion: r.kmsKeyVersion,
        maskedSecret: SECRET_MASK_SENTINEL,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
      deliveries: deliveries.map((d) => ({
        id: d.id,
        webhookId: d.webhookId,
        event: d.event,
        statusCode: d.statusCode,
        success: Boolean(d.success),
        responsePreview: d.responsePreview,
        signatureHeader: d.signatureHeader,
        durationMs: d.durationMs,
        attemptCount: d.attemptCount,
        maxAttempts: d.maxAttempts,
        nextRetryAt: d.nextRetryAt,
        createdAt: d.createdAt,
      })),
    });
  });

  app.post('/api/v1/webhooks', h.authenticate, h.requirePermission('webhooks:write'), async (req, res) => {
    const parsed = validateWithZod(webhookCreateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { name, url, events } = parsed.data;
    const signingSecret = parsed.data.signingSecret || `whsec_${generateSecureToken(24)}`;

    try {
      await assertSafeOutboundUrl(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid URL';
      if (msg.startsWith('Blocked') || msg.startsWith('SSRF') || msg.startsWith('Invalid')) {
        h.sendErr(req, res, 400, 'SSRF_BLOCKED', msg);
        return;
      }
    }

    const id = `wh_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();
    const { ciphertext, keyVersion } = await kms.encrypt(signingSecret);

    await store.repos.operations.createWebhook({
      id,
      name,
      url,
      eventsJson: JSON.stringify(events),
      secretCiphertext: ciphertext,
      kmsKeyVersion: keyVersion,
      enabled: 1,
      createdAt: now,
      updatedAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'WEBHOOK_CREATED',
      resourceType: 'webhook',
      resourceId: id,
      details: { name, url, events },
      ipAddress: req.ip,
    });

    h.sendOk(
      req,
      res,
      { id, name, url, events, enabled: true, signingSecretOnce: signingSecret, maskedSecret: SECRET_MASK_SENTINEL },
      undefined,
      201
    );
  });

  app.post('/api/v1/webhooks/:webhookId/test', h.authenticate, h.requirePermission('webhooks:write'), async (req, res) => {
    try {
      const delivery = await webhooks.testWebhook(routeParam(req, 'webhookId'));
      h.sendOk(req, res, delivery);
    } catch (err) {
      h.sendErr(req, res, 404, 'NOT_FOUND', err instanceof Error ? err.message : 'Webhook test failed');
    }
  });

  app.delete('/api/v1/webhooks/:webhookId', h.authenticate, h.requirePermission('webhooks:write'), async (req, res) => {
    const webhookId = routeParam(req, 'webhookId');
    await store.repos.operations.deleteWebhook(webhookId);
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'WEBHOOK_DELETED',
      resourceType: 'webhook',
      resourceId: webhookId,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true });
  });

  // ==================== API KEYS ====================
  app.get('/api/v1/api-keys', h.authenticate, h.requirePermission('apikeys:read'), async (req, res) => {
    const rows = await store.repos.identity.listApiKeys();
    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        keyPrefix: r.keyPrefix,
        scopes: JSON.parse(r.scopesJson) as string[],
        rateLimitTier: r.rateLimitTier,
        createdBy: r.createdBy,
        revoked: Boolean(r.revoked),
        lastUsedAt: r.lastUsedAt,
        createdAt: r.createdAt,
      }))
    );
  });

  app.post('/api/v1/api-keys', h.authenticate, h.requirePermission('apikeys:write'), async (req, res) => {
    const parsed = validateWithZod(apiKeyCreateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { name, scopes, rateLimitTier: tier } = parsed.data;
    const rawKey = `cf_live_${generateSecureToken(24)}`;
    const prefix = rawKey.slice(0, 16);
    const id = `key_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();

    await store.repos.identity.createApiKey({
      id,
      name,
      keyPrefix: prefix,
      keyHash: sha256Hex(rawKey),
      scopesJson: JSON.stringify(scopes),
      rateLimitTier: tier,
      createdBy: req.actor!.email,
      createdAt: now,
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'API_KEY_CREATED',
      resourceType: 'api_key',
      resourceId: id,
      details: { name, scopes, rateLimitTier: tier },
      ipAddress: req.ip,
    });

    h.sendOk(
      req,
      res,
      { id, name, keyPrefix: prefix, rawKeyOnce: rawKey, scopes, rateLimitTier: tier, createdAt: now.toISOString() },
      undefined,
      201
    );
  });

  app.post('/api/v1/api-keys/:keyId/revoke', h.authenticate, h.requirePermission('apikeys:write'), async (req, res) => {
    const keyId = routeParam(req, 'keyId');
    await store.repos.identity.revokeApiKey(keyId);
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'API_KEY_REVOKED',
      resourceType: 'api_key',
      resourceId: keyId,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { revoked: true });
  });

  // ==================== USERS & RBAC ====================
  const listRolesWithCounts = async () => {
    const roles = await store.repos.identity.listRolesWithCounts();
    return roles.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      permissions: JSON.parse(r.permissionsJson) as Permission[],
      system: Boolean(r.isSystem),
      userCount: r.userCount,
    }));
  };

  app.get('/api/v1/users', h.authenticate, h.requirePermission('users:read'), async (req, res) => {
    const [users, roles] = await Promise.all([store.repos.identity.listUsers(), listRolesWithCounts()]);

    h.sendOk(req, res, {
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        roleId: u.roleId,
        active: Boolean(u.active),
        createdAt: u.createdAt,
        lastLoginAt: u.lastLoginAt,
      })),
      roles,
      allPermissions: ALL_PERMISSIONS,
    });
  });

  app.get('/api/v1/roles', h.authenticate, h.requirePermission('users:read'), async (req, res) => {
    h.sendOk(req, res, {
      roles: await listRolesWithCounts(),
      allPermissions: ALL_PERMISSIONS,
    });
  });

  app.post('/api/v1/roles', h.authenticate, h.requirePermission('users:write'), async (req, res) => {
    const parsed = validateWithZod(createRoleSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const derivedId =
      parsed.data.id ||
      parsed.data.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);

    const roleId = /^[a-z][a-z0-9_]{1,47}$/.test(derivedId)
      ? derivedId
      : `role_${crypto.randomBytes(4).toString('hex')}`;

    const dedupedPerms = Array.from(new Set(parsed.data.permissions)) as Permission[];
    const unauthorizedPerms = dedupedPerms.filter((p) => !req.actor!.permissions.has(p));
    if (unauthorizedPerms.length > 0) {
      h.sendErr(
        req,
        res,
        403,
        'PRIVILEGE_ESCALATION_DENIED',
        `Cannot grant permissions you do not hold: ${unauthorizedPerms.join(', ')}`
      );
      return;
    }

    try {
      await store.repos.identity.insertRoleStrict({
        id: roleId,
        name: parsed.data.name,
        description: parsed.data.description,
        permissionsJson: JSON.stringify(dedupedPerms),
        isSystem: 0,
      });
    } catch {
      h.sendErr(req, res, 409, 'ROLE_EXISTS', `A role with ID "${roleId}" already exists`);
      return;
    }

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ROLE_CREATED',
      resourceType: 'role',
      resourceId: roleId,
      details: { name: parsed.data.name, permissionCount: dedupedPerms.length, permissions: dedupedPerms },
      ipAddress: req.ip,
    });

    h.sendOk(
      req,
      res,
      {
        id: roleId,
        name: parsed.data.name,
        description: parsed.data.description,
        permissions: dedupedPerms,
        system: false,
        userCount: 0,
      },
      undefined,
      201
    );
  });

  app.patch('/api/v1/roles/:roleId', h.authenticate, h.requirePermission('users:write'), async (req, res) => {
    const parsed = validateWithZod(updateRoleSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const roleId = routeParam(req, 'roleId');
    const existing = await store.repos.identity.getRoleById(roleId);

    if (!existing) {
      h.sendErr(req, res, 404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`);
      return;
    }

    const nextName = parsed.data.name ?? existing.name;
    const nextDescription = parsed.data.description ?? existing.description;
    let nextPerms = JSON.parse(existing.permissionsJson) as Permission[];

    if (parsed.data.permissions !== undefined) {
      const deduped = Array.from(new Set(parsed.data.permissions)) as Permission[];
      if (roleId === 'platform_admin') {
        const missingCore = ALL_PERMISSIONS.filter((p) => !deduped.includes(p));
        if (missingCore.length > 0) {
          h.sendErr(
            req,
            res,
            400,
            'SYSTEM_ADMIN_PROTECTED',
            'Platform Admin must retain full system permissions to prevent administrative lockout.'
          );
          return;
        }
      }
      const unauthorizedPerms = deduped.filter((p) => !req.actor!.permissions.has(p));
      if (unauthorizedPerms.length > 0) {
        h.sendErr(
          req,
          res,
          403,
          'PRIVILEGE_ESCALATION_DENIED',
          `Cannot grant permissions you do not hold: ${unauthorizedPerms.join(', ')}`
        );
        return;
      }
      nextPerms = deduped;
    }

    await store.repos.identity.updateRole(roleId, {
      name: nextName,
      description: nextDescription,
      permissionsJson: JSON.stringify(nextPerms),
    });

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ROLE_UPDATED',
      resourceType: 'role',
      resourceId: roleId,
      details: { name: nextName, permissionCount: nextPerms.length, permissions: nextPerms },
      ipAddress: req.ip,
    });

    const userCount = await store.repos.identity.countUsersByRole(roleId);

    h.sendOk(req, res, {
      id: roleId,
      name: nextName,
      description: nextDescription,
      permissions: nextPerms,
      system: Boolean(existing.isSystem),
      userCount,
    });
  });

  app.delete('/api/v1/roles/:roleId', h.authenticate, h.requirePermission('users:write'), async (req, res) => {
    const roleId = routeParam(req, 'roleId');
    const existing = await store.repos.identity.getRoleById(roleId);

    if (!existing) {
      h.sendErr(req, res, 404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`);
      return;
    }
    if (existing.isSystem) {
      h.sendErr(req, res, 400, 'SYSTEM_ROLE_PROTECTED', 'Built-in system roles cannot be deleted.');
      return;
    }

    const assignedCount = await store.repos.identity.countUsersByRole(roleId);
    if (assignedCount > 0) {
      h.sendErr(
        req,
        res,
        409,
        'ROLE_IN_USE',
        `Cannot delete role "${existing.name}": ${assignedCount} user(s) are currently assigned to it.`
      );
      return;
    }

    await store.repos.identity.deleteRole(roleId);

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ROLE_DELETED',
      resourceType: 'role',
      resourceId: roleId,
      details: { name: existing.name },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, { deleted: true, id: roleId });
  });

  app.post('/api/v1/users', h.authenticate, h.requirePermission('users:write'), async (req, res) => {
    const parsed = validateWithZod(createUserSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { fullName, roleId, password } = parsed.data;
    const roleExists = await store.repos.identity.getRoleById(roleId);
    if (!roleExists) {
      h.sendErr(req, res, 400, 'INVALID_ROLE', `Role ${roleId} does not exist`);
      return;
    }

    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();
    try {
      await store.repos.identity.insertUserStrict({
        id,
        email,
        fullName,
        passwordHash: hashPassword(password),
        roleId,
        active: 1,
        createdAt: now,
      });
    } catch {
      h.sendErr(req, res, 409, 'EMAIL_EXISTS', 'A user with this email already exists');
      return;
    }

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'USER_CREATED',
      resourceType: 'user',
      resourceId: id,
      details: { email, roleId },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, { id, email, fullName, roleId, active: true, createdAt: now.toISOString() }, undefined, 201);
  });

  app.patch('/api/v1/users/:userId', h.authenticate, h.requirePermission('users:write'), async (req, res) => {
    const parsed = validateWithZod(updateUserSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const userId = routeParam(req, 'userId');
    const { roleId, active } = parsed.data;
    const patch: Partial<{ roleId: string; active: number }> = {};
    if (roleId) {
      const roleExists = await store.repos.identity.getRoleById(roleId);
      if (!roleExists) {
        h.sendErr(req, res, 400, 'INVALID_ROLE', `Role ${roleId} does not exist`);
        return;
      }
      patch.roleId = roleId;
    }
    if (active !== undefined) {
      patch.active = active ? 1 : 0;
    }
    if (Object.keys(patch).length > 0) {
      await store.repos.identity.updateUser(userId, patch);
    }

    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'USER_UPDATED',
      resourceType: 'user',
      resourceId: userId,
      details: { roleId, active },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { updated: true });
  });
}
