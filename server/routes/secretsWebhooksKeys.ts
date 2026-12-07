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
  secretUpsertSchema,
  updateRoleSchema,
  updateUserSchema,
  validateWithZod,
  webhookCreateSchema,
  routeParam,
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
  app.get('/api/v1/secrets', h.authenticate, h.requirePermission('secrets:read'), (req, res) => {
    const rows = store.db
      .prepare('SELECT id, key_name, scope, job_id, description, kms_key_version, created_by, updated_at FROM secrets_vault ORDER BY key_name ASC')
      .all() as Array<Record<string, unknown>>;

    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: String(r.id),
        keyName: String(r.key_name),
        scope: String(r.scope),
        jobId: r.job_id ? String(r.job_id) : null,
        description: String(r.description ?? ''),
        kmsKeyVersion: Number(r.kms_key_version),
        maskedValue: SECRET_MASK_SENTINEL,
        createdBy: String(r.created_by),
        updatedAt: String(r.updated_at),
      }))
    );
  });

  app.post('/api/v1/secrets', h.authenticate, h.requirePermission('secrets:write'), (req, res) => {
    const parsed = validateWithZod(secretUpsertSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { keyName, value, scope } = parsed.data;
    const jobId = scope === 'job' && parsed.data.jobId ? parsed.data.jobId : null;
    const description = parsed.data.description ?? '';

    const { ciphertext, keyVersion } = kms.encrypt(value);
    const now = new Date().toISOString();
    const existing = store.db
      .prepare('SELECT id FROM secrets_vault WHERE key_name = ? AND scope = ? AND (job_id IS ? OR job_id = ?)')
      .get(keyName, scope, jobId, jobId) as { id: string } | undefined;

    const id = existing?.id ?? `sec_${crypto.randomBytes(6).toString('hex')}`;
    if (existing) {
      store.db
        .prepare('UPDATE secrets_vault SET ciphertext = ?, kms_key_version = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(ciphertext, keyVersion, description, now, id);
    } else {
      store.db
        .prepare(
          `INSERT INTO secrets_vault (id, key_name, scope, job_id, description, ciphertext, kms_key_version, created_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, keyName, scope, jobId, description, ciphertext, keyVersion, req.actor!.email, now);
    }

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: existing ? 'SECRET_ROTATED' : 'SECRET_CREATED',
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
        updatedAt: now,
      },
      undefined,
      existing ? 200 : 201
    );
  });

  app.delete('/api/v1/secrets/:secretId', h.authenticate, h.requirePermission('secrets:write'), (req, res) => {
    const row = store.db.prepare('SELECT key_name FROM secrets_vault WHERE id = ?').get(routeParam(req, 'secretId')) as
      | { key_name: string }
      | undefined;
    if (!row) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Secret not found');
      return;
    }
    store.db.prepare('DELETE FROM secrets_vault WHERE id = ?').run(routeParam(req, 'secretId'));
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'SECRET_DELETED',
      resourceType: 'secret',
      resourceId: routeParam(req, 'secretId'),
      details: { keyName: row.key_name },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true });
  });

  // ==================== WEBHOOKS (HMAC-SHA256) ====================
  app.get('/api/v1/webhooks', h.authenticate, h.requirePermission('webhooks:read'), (req, res) => {
    const rows = store.db.prepare('SELECT * FROM webhooks ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    const deliveries = store.db
      .prepare('SELECT * FROM webhook_deliveries ORDER BY created_at DESC LIMIT 40')
      .all() as Array<Record<string, unknown>>;

    h.sendOk(req, res, {
      availableEvents: WEBHOOK_EVENTS,
      webhooks: rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        url: String(r.url),
        events: JSON.parse(String(r.events_json)) as string[],
        enabled: Boolean(r.enabled),
        kmsKeyVersion: Number(r.kms_key_version),
        maskedSecret: SECRET_MASK_SENTINEL,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })),
      deliveries: deliveries.map((d) => ({
        id: String(d.id),
        webhookId: String(d.webhook_id),
        event: String(d.event),
        statusCode: d.status_code === null ? null : Number(d.status_code),
        success: Boolean(d.success),
        responsePreview: String(d.response_preview ?? ''),
        signatureHeader: String(d.signature_header),
        durationMs: Number(d.duration_ms),
        attemptCount: Number(d.attempt_count ?? 1),
        maxAttempts: Number(d.max_attempts ?? 4),
        nextRetryAt: d.next_retry_at ? String(d.next_retry_at) : null,
        createdAt: String(d.created_at),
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
    const now = new Date().toISOString();
    const { ciphertext, keyVersion } = kms.encrypt(signingSecret);

    store.db
      .prepare(
        `INSERT INTO webhooks (id, name, url, events_json, secret_ciphertext, kms_key_version, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, name, url, JSON.stringify(events), ciphertext, keyVersion, now, now);

    store.appendAudit({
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

  app.delete('/api/v1/webhooks/:webhookId', h.authenticate, h.requirePermission('webhooks:write'), (req, res) => {
    store.db.prepare('DELETE FROM webhooks WHERE id = ?').run(routeParam(req, 'webhookId'));
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'WEBHOOK_DELETED',
      resourceType: 'webhook',
      resourceId: routeParam(req, 'webhookId'),
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { deleted: true });
  });

  // ==================== API KEYS ====================
  app.get('/api/v1/api-keys', h.authenticate, h.requirePermission('apikeys:read'), (req, res) => {
    const rows = store.db
      .prepare('SELECT id, name, key_prefix, scopes_json, rate_limit_tier, created_by, revoked, last_used_at, created_at FROM api_keys ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    h.sendOk(
      req,
      res,
      rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        keyPrefix: String(r.key_prefix),
        scopes: JSON.parse(String(r.scopes_json)) as string[],
        rateLimitTier: String(r.rate_limit_tier),
        createdBy: String(r.created_by),
        revoked: Boolean(r.revoked),
        lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
        createdAt: String(r.created_at),
      }))
    );
  });

  app.post('/api/v1/api-keys', h.authenticate, h.requirePermission('apikeys:write'), (req, res) => {
    const parsed = validateWithZod(apiKeyCreateSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { name, scopes, rateLimitTier: tier } = parsed.data;
    const rawKey = `cf_live_${generateSecureToken(24)}`;
    const prefix = rawKey.slice(0, 16);
    const id = `key_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    store.db
      .prepare(
        `INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes_json, rate_limit_tier, created_by, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(id, name, prefix, sha256Hex(rawKey), JSON.stringify(scopes), tier, req.actor!.email, now);

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'API_KEY_CREATED',
      resourceType: 'api_key',
      resourceId: id,
      details: { name, scopes, rateLimitTier: tier },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, { id, name, keyPrefix: prefix, rawKeyOnce: rawKey, scopes, rateLimitTier: tier, createdAt: now }, undefined, 201);
  });

  app.post('/api/v1/api-keys/:keyId/revoke', h.authenticate, h.requirePermission('apikeys:write'), (req, res) => {
    store.db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?').run(routeParam(req, 'keyId'));
    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'API_KEY_REVOKED',
      resourceType: 'api_key',
      resourceId: routeParam(req, 'keyId'),
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { revoked: true });
  });

  // ==================== USERS & RBAC ====================
  const listRolesWithCounts = () => {
    const roles = store.db
      .prepare(
        `SELECT r.id, r.name, r.description, r.permissions_json, r.is_system,
                COUNT(u.id) as user_count
         FROM roles r
         LEFT JOIN users u ON u.role_id = r.id
         GROUP BY r.id
         ORDER BY r.is_system DESC, r.id ASC`
      )
      .all() as Array<Record<string, unknown>>;

    return roles.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      permissions: JSON.parse(String(r.permissions_json)) as Permission[],
      system: Boolean(r.is_system),
      userCount: Number(r.user_count ?? 0),
    }));
  };

  app.get('/api/v1/users', h.authenticate, h.requirePermission('users:read'), (req, res) => {
    const users = store.db
      .prepare('SELECT id, email, full_name, role_id, active, created_at, last_login_at FROM users ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;

    h.sendOk(req, res, {
      users: users.map((u) => ({
        id: String(u.id),
        email: String(u.email),
        fullName: String(u.full_name),
        roleId: String(u.role_id),
        active: Boolean(u.active),
        createdAt: String(u.created_at),
        lastLoginAt: u.last_login_at ? String(u.last_login_at) : null,
      })),
      roles: listRolesWithCounts(),
      allPermissions: ALL_PERMISSIONS,
    });
  });

  app.get('/api/v1/roles', h.authenticate, h.requirePermission('users:read'), (req, res) => {
    h.sendOk(req, res, {
      roles: listRolesWithCounts(),
      allPermissions: ALL_PERMISSIONS,
    });
  });

  app.post('/api/v1/roles', h.authenticate, h.requirePermission('users:write'), (req, res) => {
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
      store.db
        .prepare('INSERT INTO roles (id, name, description, permissions_json, is_system) VALUES (?, ?, ?, ?, 0)')
        .run(roleId, parsed.data.name, parsed.data.description, JSON.stringify(dedupedPerms));
    } catch {
      h.sendErr(req, res, 409, 'ROLE_EXISTS', `A role with ID "${roleId}" already exists`);
      return;
    }

    store.appendAudit({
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

  app.patch('/api/v1/roles/:roleId', h.authenticate, h.requirePermission('users:write'), (req, res) => {
    const parsed = validateWithZod(updateRoleSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const roleId = routeParam(req, 'roleId');
    const existing = store.db
      .prepare('SELECT id, name, description, permissions_json, is_system FROM roles WHERE id = ?')
      .get(roleId) as
      | { id: string; name: string; description: string; permissions_json: string; is_system: number }
      | undefined;

    if (!existing) {
      h.sendErr(req, res, 404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`);
      return;
    }

    const nextName = parsed.data.name ?? existing.name;
    const nextDescription = parsed.data.description ?? existing.description;
    let nextPerms = JSON.parse(existing.permissions_json) as Permission[];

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

    store.db
      .prepare('UPDATE roles SET name = ?, description = ?, permissions_json = ? WHERE id = ?')
      .run(nextName, nextDescription, JSON.stringify(nextPerms), roleId);

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'ROLE_UPDATED',
      resourceType: 'role',
      resourceId: roleId,
      details: { name: nextName, permissionCount: nextPerms.length, permissions: nextPerms },
      ipAddress: req.ip,
    });

    const countRow = store.db
      .prepare('SELECT COUNT(*) as c FROM users WHERE role_id = ?')
      .get(roleId) as { c: number };

    h.sendOk(req, res, {
      id: roleId,
      name: nextName,
      description: nextDescription,
      permissions: nextPerms,
      system: Boolean(existing.is_system),
      userCount: Number(countRow?.c ?? 0),
    });
  });

  app.delete('/api/v1/roles/:roleId', h.authenticate, h.requirePermission('users:write'), (req, res) => {
    const roleId = routeParam(req, 'roleId');
    const existing = store.db
      .prepare('SELECT id, name, is_system FROM roles WHERE id = ?')
      .get(roleId) as { id: string; name: string; is_system: number } | undefined;

    if (!existing) {
      h.sendErr(req, res, 404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`);
      return;
    }
    if (existing.is_system) {
      h.sendErr(req, res, 400, 'SYSTEM_ROLE_PROTECTED', 'Built-in system roles cannot be deleted.');
      return;
    }

    const assignedCount = (
      store.db.prepare('SELECT COUNT(*) as c FROM users WHERE role_id = ?').get(roleId) as { c: number }
    ).c;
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

    store.db.prepare('DELETE FROM roles WHERE id = ?').run(roleId);

    store.appendAudit({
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

  app.post('/api/v1/users', h.authenticate, h.requirePermission('users:write'), (req, res) => {
    const parsed = validateWithZod(createUserSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { fullName, roleId, password } = parsed.data;
    const roleExists = store.db.prepare('SELECT 1 FROM roles WHERE id = ?').get(roleId);
    if (!roleExists) {
      h.sendErr(req, res, 400, 'INVALID_ROLE', `Role ${roleId} does not exist`);
      return;
    }

    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    try {
      store.db
        .prepare('INSERT INTO users (id, email, full_name, password_hash, role_id, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .run(id, email, fullName, hashPassword(password), roleId, now);
    } catch {
      h.sendErr(req, res, 409, 'EMAIL_EXISTS', 'A user with this email already exists');
      return;
    }

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'USER_CREATED',
      resourceType: 'user',
      resourceId: id,
      details: { email, roleId },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, { id, email, fullName, roleId, active: true, createdAt: now }, undefined, 201);
  });

  app.patch('/api/v1/users/:userId', h.authenticate, h.requirePermission('users:write'), (req, res) => {
    const parsed = validateWithZod(updateUserSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    const { roleId, active } = parsed.data;
    if (roleId) {
      const roleExists = store.db.prepare('SELECT 1 FROM roles WHERE id = ?').get(roleId);
      if (!roleExists) {
        h.sendErr(req, res, 400, 'INVALID_ROLE', `Role ${roleId} does not exist`);
        return;
      }
      store.db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(roleId, routeParam(req, 'userId'));
    }
    if (active !== undefined) {
      store.db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, routeParam(req, 'userId'));
    }

    store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'USER_UPDATED',
      resourceType: 'user',
      resourceId: routeParam(req, 'userId'),
      details: { roleId, active },
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { updated: true });
  });
}
