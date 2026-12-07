import crypto from 'node:crypto';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import { AgentTransportManager } from './agentTransport.js';
import { BackupService } from './backups.js';
import { ClusterLeaderCoordinator } from './clusterLeader.js';
import { generateSecureToken, sha256Hex, verifyPassword } from './crypto.js';
import { DagService } from './dag.js';
import { ControlPlaneDb } from './db.js';
import { JobExecutor } from './executor.js';
import { GarageStorageService } from './garageStorage.js';
import { JetStreamMeshService, resolveProcessRole } from './jetstream.js';
import { KmsService } from './kms.js';
import { RunLogBatcher } from './logBatcher.js';
import { AuditMerkleService } from './merkleAudit.js';
import { renderPrometheusMetrics } from './metrics.js';
import { buildOpenApiSpec, normalizeApiDocsLocale, renderScalarDocsHtml } from './openapi.js';
import { ResultDeliveryService } from './resultDelivery.js';
import { RetentionService } from './retention.js';
import { createAuthenticateAgent, registerAgentProtocolRoutes } from './routes/agentProtocolRoutes.js';
import { registerAsyncConnectorsAndDagRoutes } from './routes/asyncConnectorsDag.js';
import { registerAuditRoutes } from './routes/auditLogsRoutes.js';
import { registerFleetUpdateRoutes } from './routes/fleetUpdates.js';
import { DEFAULT_SECURITY_ENDPOINTS, registerGovernanceAndHaRoutes } from './routes/governanceHa.js';
import { registerHighScaleRoutes } from './routes/highScaleRoutes.js';
import { registerJobsRunsAndDlqRoutes } from './routes/jobsRunsRoutes.js';
import { registerMigrationsTelemetryAndXcomRoutes } from './routes/migrationsTelemetry.js';
import { registerSecretsWebhooksKeysAndUsersRoutes } from './routes/secretsWebhooksKeys.js';
import { registerSecurityAdminRoutes } from './routes/securityAdminRoutes.js';
import { CronScheduler } from './scheduler.js';
import {
  apiKeyRateLimiter,
  ipRateLimiter,
  securityHeadersMiddleware,
  TIER_RATE_LIMITS,
} from './security.js';
import { SseTicketStore } from './sseTickets.js';
import { TelemetryService, type W3CTraceContext } from './telemetry.js';
import {
  type ApiResponseEnvelope,
  type Permission,
  type ProcessRole,
  type RateLimitTier,
  type SecurityEndpointsConfig,
} from './types.js';
import { demoLoginSchema, loginSchema, validateWithZod } from './validation.js';
import { WebhookService } from './webhooks.js';
import { XcomService } from './xcom.js';

export interface AuthActor {
  type: 'session' | 'api_key';
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  permissions: Set<Permission>;
  csrfToken?: string;
}

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      traceContext?: W3CTraceContext;
      actor?: AuthActor;
    }
  }
}

export interface PlatformContext {
  app: express.Express;
  role: ProcessRole;
  store: ControlPlaneDb;
  kms: KmsService;
  webhooks: WebhookService;
  backups: BackupService;
  agentTransport: AgentTransportManager;
  dag: DagService;
  retention: RetentionService;
  leader: ClusterLeaderCoordinator;
  sseTickets: SseTicketStore;
  xcom: XcomService;
  telemetry: TelemetryService;
  garage: GarageStorageService;
  logBatcher: RunLogBatcher;
  merkleAudit: AuditMerkleService;
  jetstream: JetStreamMeshService;
  resultDelivery: ResultDeliveryService;
  executor: JobExecutor;
  scheduler: CronScheduler;
  close: () => void;
}

function sendOk<T>(req: Request, res: Response, data: T, meta?: Record<string, unknown>, status = 200): void {
  const body: ApiResponseEnvelope<T> = {
    api_version: 'v1',
    request_id: req.requestId ?? crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    success: true,
    data,
    ...(meta ? { meta } : {}),
    error: null,
  };
  res.status(status).json(body);
}

function sendErr(req: Request, res: Response, status: number, code: string, message: string, details?: unknown): void {
  const body: ApiResponseEnvelope<null> = {
    api_version: 'v1',
    request_id: req.requestId ?? crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    success: false,
    data: null,
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  };
  res.status(status).json(body);
}

function parseCookies(header?: string): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      // Ignore malformed percent-encoding instead of crashing the request
    }
  }
  return result;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `cf_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${60 * 60 * 24}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = ['cf_session=', 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function createPlatform(options?: {
  dbPath?: string;
  masterKey?: string;
  startScheduler?: boolean;
  role?: ProcessRole;
}): PlatformContext {
  const role = resolveProcessRole(options?.role);
  const store = new ControlPlaneDb(options?.dbPath, options?.masterKey);
  const kms = new KmsService(store);
  const webhooks = new WebhookService(store, kms);
  const backups = new BackupService(store, kms);
  const agentTransport = new AgentTransportManager(store, kms);
  const dag = new DagService(store);
  const retention = new RetentionService(store);
  const leader = new ClusterLeaderCoordinator(store);
  const sseTickets = new SseTicketStore();
  const xcom = new XcomService(store);
  const telemetry = new TelemetryService(store);
  const garage = new GarageStorageService(store, kms);
  const logBatcher = new RunLogBatcher(store, garage);
  const merkleAudit = new AuditMerkleService(store);
  const jetstream = new JetStreamMeshService(store, role);
  const resultDelivery = new ResultDeliveryService(store, garage, jetstream, xcom, webhooks);
  const executor = new JobExecutor(store, kms, webhooks);
  executor.attachAgentTransport(agentTransport);
  executor.attachDagService(dag);
  executor.attachXcomService(xcom);
  executor.attachTelemetryService(telemetry);
  executor.attachLogBatcher(logBatcher);
  executor.attachResultDelivery(resultDelivery);
  resultDelivery.attachJobTrigger((jobId, opts) =>
    executor.triggerJob(jobId, {
      trigger: 'API',
      correlationId: opts.correlationId,
      workflowRunId: opts.workflowRunId,
      envOverrides: opts.envOverrides,
      actorEmail: opts.actorEmail,
    })
  );
  const scheduler = new CronScheduler(store, executor, leader, webhooks, retention, merkleAudit);

  const shouldStartScheduler =
    options?.startScheduler !== undefined ? options.startScheduler : role === 'all' || role === 'scheduler';
  if (shouldStartScheduler) {
    scheduler.start();
  }
  void jetstream.connectIfEnabled().catch(() => {});

  const app = express();
  app.set('trust proxy', 1);
  app.use(securityHeadersMiddleware);
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) => {
        if (
          req.headers['x-no-compression'] ||
          req.path.includes('/stream') ||
          req.headers.accept?.includes('text/event-stream')
        ) {
          return false;
        }
        return compression.filter(req, res);
      },
    })
  );
  app.use(express.json({ limit: '2mb' }));

  // Attach request_id & IP rate limiting on /api/*
  app.use((req, res, next) => {
    req.requestId = `req_${crypto.randomBytes(8).toString('hex')}`;
    res.setHeader('X-Request-Id', req.requestId);
    if (req.path.startsWith('/api/')) {
      const ip = req.ip || '127.0.0.1';
      const check = ipRateLimiter.check(ip, 600, 60_000);
      res.setHeader('X-RateLimit-Remaining', String(check.remaining));
      if (!check.allowed) {
        sendErr(req, res, 429, 'RATE_LIMITED', 'Too many requests from this IP address');
        return;
      }
    }
    next();
  });

  // OpenTelemetry W3C TraceContext propagation & span recording
  app.use(telemetry.middleware());

  const isLocalRequest = (req: Request): boolean => {
    const rawIp = (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    return rawIp === '127.0.0.1' || rawIp === '::1' || rawIp === 'localhost';
  };

  const hasValidMetricsBearer = (req: Request, cfg: SecurityEndpointsConfig): boolean => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ') || !cfg.metricsTokenHash) return false;
    const raw = authHeader.slice(7).trim();
    const providedHash = sha256Hex(raw);
    const a = Buffer.from(providedHash, 'hex');
    const b = Buffer.from(cfg.metricsTokenHash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  };

  const hasAuthenticatedSessionOrKey = (req: Request): boolean => {
    const cookies = parseCookies(req.headers.cookie);
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const raw = authHeader.slice(7).trim();
      if (raw.startsWith('cf_live_')) {
        const keyRow = store.db
          .prepare('SELECT revoked FROM api_keys WHERE key_hash = ?')
          .get(sha256Hex(raw)) as { revoked: number } | undefined;
        if (keyRow && !keyRow.revoked) return true;
      } else {
        const sess = store.db
          .prepare('SELECT expires_at FROM sessions WHERE token_hash = ?')
          .get(sha256Hex(raw)) as { expires_at: string } | undefined;
        if (sess && new Date(sess.expires_at).getTime() > Date.now()) return true;
      }
    }
    if (cookies.cf_session) {
      const sess = store.db
        .prepare('SELECT expires_at FROM sessions WHERE token_hash = ?')
        .get(sha256Hex(cookies.cf_session)) as { expires_at: string } | undefined;
      if (sess && new Date(sess.expires_at).getTime() > Date.now()) return true;
    }
    return false;
  };

  // Observability & OpenAPI routes (with optional production endpoint protection)
  app.get('/metrics', (req, res) => {
    const cfg = store.getSetting<SecurityEndpointsConfig>('security_endpoints', DEFAULT_SECURITY_ENDPOINTS);
    if (cfg.protectMetrics) {
      const allowedLocal = cfg.allowLocalhostMetricsWithoutToken !== false && isLocalRequest(req);
      if (!allowedLocal && !hasValidMetricsBearer(req, cfg) && !hasAuthenticatedSessionOrKey(req)) {
        res.status(401).setHeader('WWW-Authenticate', 'Bearer realm="CronForge Metrics"').send('Unauthorized\n');
        return;
      }
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(renderPrometheusMetrics(store, leader));
  });

  app.get('/api/v1/openapi.json', (req, res) => {
    const cfg = store.getSetting<SecurityEndpointsConfig>('security_endpoints', DEFAULT_SECURITY_ENDPOINTS);
    if (cfg.protectApiDocs && !hasAuthenticatedSessionOrKey(req)) {
      sendErr(req, res, 401, 'DOCS_PROTECTED', 'Authentication required to access OpenAPI specification');
      return;
    }
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const proto = rawProto === 'https' ? 'https' : 'http';
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
    const host = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawHost) ? rawHost : 'localhost:3000';
    const locale = normalizeApiDocsLocale(req.query.lang ?? req.headers['accept-language']);
    res.json(buildOpenApiSpec(`${proto}://${host}`, locale));
  });

  app.get('/api/docs', (req, res) => {
    const cfg = store.getSetting<SecurityEndpointsConfig>('security_endpoints', DEFAULT_SECURITY_ENDPOINTS);
    if (cfg.protectApiDocs && !hasAuthenticatedSessionOrKey(req)) {
      res.status(401).send('Authentication required to view API documentation');
      return;
    }
    const locale = normalizeApiDocsLocale(req.query.lang);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderScalarDocsHtml({ locale }));
  });

  app.get('/api/v1/health', (req, res) => {
    const schedulerCfg = store.getSetting<{ enabled: boolean }>('scheduler', { enabled: true });
    const lease = leader.getStatus();
    sendOk(req, res, {
      status: 'healthy',
      role,
      dialect: store.adapter.dialect,
      executionBackend: process.env.EXECUTION_BACKEND === 'rust' ? 'rust' : 'node',
      schedulerEnabled: schedulerCfg.enabled && shouldStartScheduler,
      isClusterLeader: lease.isLeader,
      clusterNodeId: lease.nodeId,
      garageEnabled: garage.isReady(),
      jetstreamConnected: jetstream.isConnected(),
      activeLocks: executor.getActiveLocks().length,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  // Helper to resolve authentication from Session Cookie, Bearer Session, Bearer API Key, or 30s single-use SSE Ticket
  const authenticate = (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    const cookies = parseCookies(req.headers.cookie);

    const resolveSessionToken = (rawToken: string, viaCookie: boolean): AuthActor | null => {
      const tokenHash = sha256Hex(rawToken);
      const row = store.db
        .prepare(
          `SELECT s.csrf_token, s.expires_at, u.id, u.email, u.full_name, u.role_id, u.active, r.permissions_json
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           JOIN roles r ON r.id = u.role_id
           WHERE s.token_hash = ?`
        )
        .get(tokenHash) as
        | {
            csrf_token: string;
            expires_at: string;
            id: string;
            email: string;
            full_name: string;
            role_id: string;
            active: number;
            permissions_json: string;
          }
        | undefined;

      if (!row || !row.active || new Date(row.expires_at).getTime() < Date.now()) {
        return null;
      }

      const perms = new Set<Permission>(JSON.parse(row.permissions_json) as Permission[]);
      return {
        type: 'session',
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        roleId: row.role_id,
        permissions: perms,
        csrfToken: viaCookie ? row.csrf_token : undefined,
      };
    };

    // 1. Bearer Header (API Key or Session Token)
    if (authHeader?.startsWith('Bearer ')) {
      const raw = authHeader.slice(7).trim();
      if (raw.startsWith('cf_live_')) {
        const keyHash = sha256Hex(raw);
        const keyRow = store.db
          .prepare('SELECT id, name, scopes_json, rate_limit_tier, revoked FROM api_keys WHERE key_hash = ?')
          .get(keyHash) as
          | { id: string; name: string; scopes_json: string; rate_limit_tier: RateLimitTier; revoked: number }
          | undefined;

        if (!keyRow || keyRow.revoked) {
          sendErr(req, res, 401, 'INVALID_API_KEY', 'API key is invalid or revoked');
          return;
        }

        const tier = TIER_RATE_LIMITS[keyRow.rate_limit_tier] ?? TIER_RATE_LIMITS.standard;
        const limit = apiKeyRateLimiter.check(`key:${keyRow.id}`, tier.maxRequests, tier.windowMs);
        res.setHeader('X-RateLimit-Tier', keyRow.rate_limit_tier);
        res.setHeader('X-RateLimit-Remaining', String(limit.remaining));
        if (!limit.allowed) {
          sendErr(req, res, 429, 'API_KEY_RATE_LIMITED', `Rate limit exceeded for tier "${keyRow.rate_limit_tier}"`);
          return;
        }

        store.db
          .prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
          .run(new Date().toISOString(), keyRow.id);

        req.actor = {
          type: 'api_key',
          id: keyRow.id,
          email: `apikey:${keyRow.name}`,
          fullName: keyRow.name,
          roleId: 'api_consumer',
          permissions: new Set<Permission>(JSON.parse(keyRow.scopes_json) as Permission[]),
        };
        next();
        return;
      }

      const sessionActor = resolveSessionToken(raw, false);
      if (sessionActor) {
        req.actor = sessionActor;
        next();
        return;
      }
    }

    // 2. Session Cookie
    if (cookies.cf_session) {
      const sessionActor = resolveSessionToken(cookies.cf_session, true);
      if (sessionActor) {
        // CSRF enforcement on all mutating cookie-authenticated requests
        const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
        if (isMutating) {
          const headerCsrf = String(req.headers['x-csrf-token'] ?? '');
          const requestedWith = String(req.headers['x-requested-with'] ?? '');
          const expectedCsrf = sessionActor.csrfToken ?? '';
          const headerBuf = Buffer.from(headerCsrf, 'utf8');
          const expectedBuf = Buffer.from(expectedCsrf, 'utf8');
          const csrfValid =
            headerBuf.length > 0 &&
            headerBuf.length === expectedBuf.length &&
            crypto.timingSafeEqual(headerBuf, expectedBuf);
          if (!csrfValid || requestedWith !== 'CronForge') {
            sendErr(req, res, 403, 'CSRF_VALIDATION_FAILED', 'Invalid or missing CSRF protection token');
            return;
          }
        }
        req.actor = sessionActor;
        next();
        return;
      }
    }

    // 3. Short-lived single-use SSE handshake ticket (GET only, strictly for EventSource stream paths)
    const sseTicket = typeof req.query.ticket === 'string' ? req.query.ticket : undefined;
    if (req.method === 'GET' && sseTicket && (req.path === '/api/v1/events/stream' || req.path.endsWith('/stream'))) {
      const scope = req.path === '/api/v1/events/stream' ? 'events' : 'run_logs';
      const runMatch = req.path.match(/^\/api\/v1\/runs\/([^/]+)\/stream$/);
      const consumed = sseTickets.consume(sseTicket, scope, runMatch?.[1]);
      if (consumed) {
        req.actor = {
          type: 'session',
          id: consumed.userId,
          email: consumed.email,
          fullName: consumed.email,
          roleId: consumed.roleId,
          permissions: new Set<Permission>(consumed.permissions),
        };
        next();
        return;
      }
    }

    sendErr(req, res, 401, 'UNAUTHORIZED', 'Authentication required');
  };

  const requirePermission = (permission: Permission) => {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!req.actor) {
        sendErr(req, res, 401, 'UNAUTHORIZED', 'Authentication required');
        return;
      }
      if (!req.actor.permissions.has(permission)) {
        sendErr(req, res, 403, 'FORBIDDEN', `Missing required permission: ${permission}`);
        return;
      }
      next();
    };
  };

  const issueSession = (req: Request, res: Response, userRow: { id: string; email: string; full_name: string; role_id: string }) => {
    const rawToken = generateSecureToken(32);
    const tokenHash = sha256Hex(rawToken);
    const csrfToken = generateSecureToken(24);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

    store.db
      .prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash, userRow.id, csrfToken, now.toISOString(), expiresAt);
    store.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now.toISOString(), userRow.id);

    const role = store.db
      .prepare('SELECT name, permissions_json FROM roles WHERE id = ?')
      .get(userRow.role_id) as { name: string; permissions_json: string };

    setSessionCookie(req, res, rawToken);

    store.appendAudit({
      actorId: userRow.id,
      actorEmail: userRow.email,
      action: 'AUTH_LOGIN',
      resourceType: 'session',
      resourceId: userRow.id,
      details: { roleId: userRow.role_id },
      ipAddress: req.ip,
    });

    sendOk(req, res, {
      user: {
        id: userRow.id,
        email: userRow.email,
        fullName: userRow.full_name,
        roleId: userRow.role_id,
        roleName: role.name,
        permissions: JSON.parse(role.permissions_json) as Permission[],
      },
      csrfToken,
      sessionToken: rawToken,
    });
  };

  // ==================== AUTH ROUTES ====================
  app.post('/api/v1/auth/login', (req, res) => {
    const parsed = validateWithZod(loginSchema, req.body ?? {});
    if (!parsed.ok) {
      sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    const email = parsed.data.email.toLowerCase();
    const password = parsed.data.password;

    const loginKey = `login:${req.ip || '127.0.0.1'}:${email}`;
    const loginLimit = ipRateLimiter.check(loginKey, 15, 5 * 60_000);
    if (!loginLimit.allowed) {
      sendErr(req, res, 429, 'LOGIN_RATE_LIMITED', 'Too many login attempts. Please wait a few minutes and try again.');
      return;
    }

    const user = store.db
      .prepare('SELECT id, email, full_name, password_hash, role_id, active FROM users WHERE lower(email) = ?')
      .get(email) as
      | { id: string; email: string; full_name: string; password_hash: string; role_id: string; active: number }
      | undefined;

    if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
      sendErr(req, res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      return;
    }

    issueSession(req, res, user);
  });

  // Demo quick-access role login (explicitly requested for Admin, Operator, Auditor preview)
  app.post('/api/v1/auth/demo-login', (req, res) => {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_LOGIN !== 'true') {
      sendErr(req, res, 403, 'DEMO_LOGIN_DISABLED', 'Demo quick-login is disabled in production');
      return;
    }
    const parsed = validateWithZod(demoLoginSchema, req.body ?? {});
    if (!parsed.ok) {
      sendErr(req, res, 400, 'INVALID_ROLE', parsed.message, parsed.issues);
      return;
    }
    const roleMap: Record<string, string> = {
      platform_admin: 'admin@cronforge.io',
      job_operator: 'operator@cronforge.io',
      auditor: 'auditor@cronforge.io',
    };
    const email = roleMap[parsed.data.role];
    const user = store.db
      .prepare('SELECT id, email, full_name, role_id, active FROM users WHERE email = ?')
      .get(email) as { id: string; email: string; full_name: string; role_id: string; active: number } | undefined;

    if (!user || !user.active) {
      sendErr(req, res, 404, 'USER_NOT_FOUND', 'Demo account not found');
      return;
    }
    issueSession(req, res, user);
  });

  app.get('/api/v1/auth/me', authenticate, (req, res) => {
    const actor = req.actor!;
    const role = store.db
      .prepare('SELECT name FROM roles WHERE id = ?')
      .get(actor.roleId) as { name: string } | undefined;
    sendOk(req, res, {
      user: {
        id: actor.id,
        email: actor.email,
        fullName: actor.fullName,
        roleId: actor.roleId,
        roleName: role?.name ?? actor.roleId,
        permissions: Array.from(actor.permissions),
      },
      csrfToken: actor.csrfToken ?? null,
    });
  });

  app.post('/api/v1/auth/logout', authenticate, (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const authHeader = req.headers.authorization;
    const raw = cookies.cf_session || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');
    if (raw) {
      store.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(raw));
    }
    clearSessionCookie(req, res);
    sendOk(req, res, { loggedOut: true });
  });

  // ==================== MODULAR DOMAIN ROUTERS ====================
  const routeHelpers = { authenticate, requirePermission, sendOk, sendErr };
  const authenticateAgent = createAuthenticateAgent(agentTransport, sendErr);

  registerJobsRunsAndDlqRoutes(app, { store, executor, garage, logBatcher }, routeHelpers);
  registerSecurityAdminRoutes(app, { store, executor, agentTransport, telemetry, kms, backups }, routeHelpers);
  registerAgentProtocolRoutes(app, { store, executor, agentTransport, authenticateAgent }, routeHelpers);
  registerSecretsWebhooksKeysAndUsersRoutes(app, { store, kms, webhooks }, routeHelpers);
  registerAuditRoutes(app, { store, merkleAudit }, routeHelpers);
  registerAsyncConnectorsAndDagRoutes(app, { store, executor, dag, sseTickets, resultDelivery }, routeHelpers);
  registerGovernanceAndHaRoutes(app, { store, backups, retention, leader, executor, scheduler }, routeHelpers);
  registerFleetUpdateRoutes(app, { store, agentTransport, authenticateAgent }, routeHelpers);
  registerMigrationsTelemetryAndXcomRoutes(app, { store, xcom, telemetry }, routeHelpers);
  registerHighScaleRoutes(app, { store, garage, logBatcher, jetstream, executor }, routeHelpers);

  return {
    app,
    role,
    store,
    kms,
    webhooks,
    backups,
    agentTransport,
    dag,
    retention,
    leader,
    sseTickets,
    xcom,
    telemetry,
    garage,
    logBatcher,
    merkleAudit,
    jetstream,
    resultDelivery,
    executor,
    scheduler,
    close: () => {
      scheduler.stop();
      executor.shutdown();
      void logBatcher.close();
      void jetstream.close();
      void agentTransport.close();
      store.adapter.close();
    },
  };
}
