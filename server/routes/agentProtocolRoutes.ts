import type { Express, NextFunction, Request, Response } from 'express';
import type { AgentTransportManager } from '../agentTransport.js';
import type { ControlPlaneDb } from '../db.js';
import { extractClientCertFingerprint, normalizeCertFingerprint } from '../ed25519.js';
import { eventBus } from '../eventBus.js';
import type { JobExecutor } from '../executor.js';
import { logger } from '../logger.js';
import type { AgentTransportMode, ExecutionMode, RemoteAgentRecord, RunStatus } from '../types.js';
import { agentEnrollSchema, enrollmentTokenCreateSchema, routeParam, validateWithZod } from '../validation.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export type AgentAuthMiddleware = (req: Request, res: Response, next: NextFunction) => void | Promise<void>;

export function createAuthenticateAgent(
  agentTransport: AgentTransportManager,
  sendErr: RouteHelpers['sendErr']
): AgentAuthMiddleware {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization;
      const raw = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const agent = await agentTransport.authenticateAgentToken(raw);
      if (!agent) {
        sendErr(req, res, 401, 'INVALID_AGENT_TOKEN', 'Valid remote agent Bearer token required');
        return;
      }

      const mtlsPolicy = await agentTransport.getMtlsPolicy();
      if (mtlsPolicy.mode !== 'off') {
        const extracted = extractClientCertFingerprint(req, mtlsPolicy);
        const pinned = agent.clientCertFingerprint ? normalizeCertFingerprint(agent.clientCertFingerprint) : null;

        if (mtlsPolicy.mode === 'required') {
          if (!extracted.fingerprint) {
            sendErr(req, res, 403, 'MTLS_CERT_REQUIRED', 'Client TLS certificate fingerprint is required by fleet mTLS policy');
            return;
          }
          if (pinned && extracted.fingerprint !== pinned) {
            sendErr(req, res, 403, 'MTLS_FINGERPRINT_MISMATCH', 'Presented client certificate does not match agent pinned fingerprint');
            return;
          }
          if (!pinned && mtlsPolicy.allowedFingerprints.length > 0 && !mtlsPolicy.allowedFingerprints.includes(extracted.fingerprint)) {
            sendErr(req, res, 403, 'MTLS_CERT_NOT_ALLOWED', 'Presented client certificate fingerprint is not in fleet allowlist');
            return;
          }
          if (!pinned && mtlsPolicy.allowedFingerprints.length === 0 && !extracted.verifiedByTlsSocket) {
            sendErr(req, res, 403, 'MTLS_CERT_UNVERIFIED', 'Client TLS certificate could not be verified by TLS socket or trusted proxy');
            return;
          }
          await agentTransport.markAgentMtlsVerified(agent.id, true, extracted.fingerprint);
          agent.mtlsVerified = true;
          agent.clientCertFingerprint = agent.clientCertFingerprint ?? extracted.fingerprint;
        } else if (mtlsPolicy.mode === 'optional' && extracted.fingerprint) {
          if (pinned && extracted.fingerprint !== pinned) {
            sendErr(req, res, 403, 'MTLS_FINGERPRINT_MISMATCH', 'Presented client certificate does not match agent pinned fingerprint');
            return;
          }
          await agentTransport.markAgentMtlsVerified(agent.id, true, extracted.fingerprint);
          agent.mtlsVerified = true;
          agent.clientCertFingerprint = agent.clientCertFingerprint ?? extracted.fingerprint;
        }
      }

      (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent = agent;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function registerAgentProtocolRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    executor: JobExecutor;
    agentTransport: AgentTransportManager;
    authenticateAgent: AgentAuthMiddleware;
  },
  h: RouteHelpers
): void {
  const { store, executor, agentTransport, authenticateAgent } = deps;

  // Remote Agent Fleet Admin Routes
  app.get('/api/v1/security/agents', h.authenticate, h.requirePermission('jobs:read'), async (req, res) => {
    const [agents, enrollmentTokens, transportStatus] = await Promise.all([
      agentTransport.listAgents(),
      req.actor!.permissions.has('security:read') ? agentTransport.listEnrollmentTokens() : Promise.resolve([]),
      agentTransport.getStatus(),
    ]);
    h.sendOk(req, res, { agents, enrollmentTokens, transportStatus });
  });

  app.post(
    '/api/v1/security/agents/enrollment-tokens',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      const parsed = validateWithZod(enrollmentTokenCreateSchema, req.body ?? {});
      if (!parsed.ok) {
        h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
        return;
      }
      const { name, expiresHours } = parsed.data;
      const tags = Array.isArray(parsed.data.tags)
        ? parsed.data.tags
        : String(parsed.data.tags ?? 'on-prem')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);

      const created = await agentTransport.createEnrollmentToken({
        name,
        tags,
        expiresHours,
        createdBy: req.actor!.email,
      });

      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'AGENT_ENROLLMENT_TOKEN_CREATED',
        resourceType: 'remote_agent',
        resourceId: created.record.id,
        details: { name, tags: created.record.tags, expiresHours },
        ipAddress: req.ip,
      });

      h.sendOk(req, res, created, undefined, 201);
    }
  );

  app.delete('/api/v1/security/agents/:agentId', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const agentId = routeParam(req, 'agentId');
    const removed = await agentTransport.revokeAgent(agentId);
    if (!removed) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Remote agent not found');
      return;
    }
    await store.appendAudit({
      actorId: req.actor!.id,
      actorEmail: req.actor!.email,
      action: 'REMOTE_AGENT_REVOKED',
      resourceType: 'remote_agent',
      resourceId: agentId,
      ipAddress: req.ip,
    });
    h.sendOk(req, res, { revoked: true });
  });

  // ==================== REMOTE ON-PREM AGENT PROTOCOL (HTTPS/SSE, NATS & OPTIONAL mTLS) ====================
  app.post('/api/v1/agents/enroll', async (req, res) => {
    const enrollLimit = await store.repos.operations.consumeRateLimit(
      `agent-enroll:${req.ip || '127.0.0.1'}`,
      20,
      5 * 60_000
    );
    if (!enrollLimit.allowed) {
      h.sendErr(req, res, 429, 'ENROLL_RATE_LIMITED', 'Too many agent enrollment attempts. Please wait and retry.');
      return;
    }
    const parsed = validateWithZod(agentEnrollSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }
    try {
      const mtlsPolicy = await agentTransport.getMtlsPolicy();
      const extracted = extractClientCertFingerprint(req, mtlsPolicy);
      const clientCertFingerprint = parsed.data.clientCertFingerprint
        ? (normalizeCertFingerprint(parsed.data.clientCertFingerprint) ?? undefined)
        : (extracted.fingerprint ?? undefined);

      const enrolled = await agentTransport.enrollAgent({
        enrollmentToken: parsed.data.enrollmentToken,
        name: parsed.data.name,
        osPlatform: parsed.data.osPlatform,
        arch: parsed.data.arch,
        runnerVersion: parsed.data.runnerVersion,
        maxConcurrentJobs: parsed.data.maxConcurrentJobs,
        transportMode: parsed.data.transportMode ?? 'https-sse',
        clientCertFingerprint,
      });
      await store.appendAudit({
        actorId: enrolled.agent.id,
        actorEmail: `agent:${enrolled.agent.name}`,
        action: 'REMOTE_AGENT_ENROLLED',
        resourceType: 'remote_agent',
        resourceId: enrolled.agent.id,
        details: {
          tags: enrolled.agent.tags,
          os: enrolled.agent.osPlatform,
          transport: enrolled.agent.transportMode,
          mtlsPinned: Boolean(clientCertFingerprint),
        },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, enrolled, undefined, 201);
    } catch (err) {
      h.sendErr(req, res, 401, 'ENROLLMENT_FAILED', err instanceof Error ? err.message : 'Enrollment failed');
    }
  });

  app.post('/api/v1/agents/heartbeat', authenticateAgent, async (req, res) => {
    const agent = (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent!;
    const mode: AgentTransportMode | undefined =
      req.body?.transportMode === 'nats' ? 'nats' : req.body?.transportMode === 'https-sse' ? 'https-sse' : undefined;
    const runnerVersion = req.body?.runnerVersion ? String(req.body.runnerVersion) : undefined;
    const hb = await agentTransport.recordHeartbeat(agent.id, mode, runnerVersion);
    h.sendOk(req, res, {
      ok: true,
      agentId: agent.id,
      serverTime: new Date().toISOString(),
      maxConcurrentJobs: hb.maxConcurrentJobs,
      pendingUpdate: hb.pendingUpdate,
      releasePublicKeyPem: hb.releasePublicKeyPem,
      releasePublicKeyId: hb.releasePublicKeyId,
    });
  });

  app.get('/api/v1/agents/stream', authenticateAgent, async (req, res) => {
    const agent = (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent!;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ agentId: agent.id, tags: agent.tags, channel: 'https-sse' })}\n\n`);

    const unsubscribe = await agentTransport.registerSseSubscriber(agent.id, agent.tags, res);
    const ping = setInterval(() => {
      void agentTransport.recordHeartbeat(agent.id, 'https-sse').catch((err) => {
        logger.debug({ err, agentId: agent.id }, 'SSE keepalive heartbeat update failed');
      });
      res.write(': ping\n\n');
    }, 15_000);

    req.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });

  app.post('/api/v1/agents/claim', authenticateAgent, async (req, res) => {
    const agent = (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent!;
    const claimed = await agentTransport.claimNextJob(agent);
    if (!claimed) {
      h.sendOk(req, res, { job: null });
      return;
    }
    eventBus.emitRunStatus({
      runId: claimed.runId,
      jobId: claimed.jobId,
      status: 'RUNNING',
      exitCode: null,
      durationMs: null,
      finishedAt: null,
    });
    h.sendOk(req, res, { job: claimed });
  });

  app.post('/api/v1/agents/runs/:runId/logs', authenticateAgent, async (req, res) => {
    const agent = (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent!;
    const runId = routeParam(req, 'runId');
    const run = await executor.getRunById(runId);
    if (!run) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    if (run.agentId !== agent.id) {
      h.sendErr(req, res, 403, 'FORBIDDEN', 'Remote agent is not the owner of this run');
      return;
    }
    const entries = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 500) : [];
    const written = await executor.appendRemoteLogs(runId, entries);
    h.sendOk(req, res, { written });
  });

  app.post('/api/v1/agents/runs/:runId/complete', authenticateAgent, async (req, res) => {
    const agent = (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent!;
    const runId = routeParam(req, 'runId');
    const existingRun = await executor.getRunById(runId);
    if (!existingRun) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    if (existingRun.agentId !== agent.id) {
      h.sendErr(req, res, 403, 'FORBIDDEN', 'Remote agent is not the owner of this run');
      return;
    }
    const rawStatus = String(req.body?.status ?? 'FAILED');
    const validStatus: RunStatus = (['SUCCESS', 'FAILED', 'TIMEOUT', 'KILLED'] as const).includes(
      rawStatus as 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'KILLED'
    )
      ? (rawStatus as RunStatus)
      : 'FAILED';
    const rawExecMode = req.body?.executionMode ? String(req.body.executionMode) : undefined;
    const executionMode: ExecutionMode | undefined =
      rawExecMode === 'docker-ephemeral' ||
      rawExecMode === 'local-sandbox' ||
      rawExecMode === 'remote-agent' ||
      rawExecMode === 'native-connector'
        ? rawExecMode
        : undefined;

    const updated = await executor.completeRemoteRun(runId, {
      status: validStatus,
      exitCode: req.body?.exitCode === null || req.body?.exitCode === undefined ? null : Number(req.body.exitCode),
      durationMs: Number(req.body?.durationMs ?? 1),
      errorMessage: req.body?.errorMessage ? String(req.body.errorMessage) : null,
      executionMode,
      fallbackReason: req.body?.fallbackReason ? String(req.body.fallbackReason) : null,
    });
    if (!updated) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Run not found');
      return;
    }
    h.sendOk(req, res, updated);
  });
}
