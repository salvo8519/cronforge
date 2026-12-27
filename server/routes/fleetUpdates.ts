import type { Express, NextFunction, Request, Response } from 'express';
import type { AgentTransportManager } from '../agentTransport.js';
import type { ControlPlaneDb } from '../db.js';
import { assertSafeOutboundUrl } from '../security.js';
import type { RemoteAgentRecord } from '../types.js';
import {
  agentConfigPatchSchema,
  agentMtlsPolicySchema,
  agentUpdateStatusSchema,
  releaseManifestSchema,
  routeParam,
  validateWithZod,
} from '../validation.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export function registerFleetUpdateRoutes(
  app: Express,
  deps: {
    store: ControlPlaneDb;
    agentTransport: AgentTransportManager;
    authenticateAgent: (req: Request, res: Response, next: NextFunction) => void | Promise<void>;
  },
  h: RouteHelpers
): void {
  const { store, agentTransport, authenticateAgent } = deps;

  // ==================== ADMIN FLEET CONCURRENCY & SIGNED RELEASE ROLLOUTS ====================
  app.patch(
    '/api/v1/security/agents/:agentId',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      const parsed = validateWithZod(agentConfigPatchSchema, req.body ?? {});
      if (!parsed.ok) {
        h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
        return;
      }

      const updated = await agentTransport.updateAgentConfig(routeParam(req, 'agentId'), parsed.data);
      if (!updated) {
        h.sendErr(req, res, 404, 'NOT_FOUND', 'Remote agent not found');
        return;
      }

      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'REMOTE_AGENT_CONFIG_UPDATED',
        resourceType: 'remote_agent',
        resourceId: updated.id,
        details: {
          maxConcurrentJobs: updated.maxConcurrentJobs,
          targetVersion: updated.targetVersion,
        },
        ipAddress: req.ip,
      });

      h.sendOk(req, res, updated);
    }
  );

  app.get(
    '/api/v1/security/agent-releases',
    h.authenticate,
    h.requirePermission('security:read'),
    async (req, res) => {
      h.sendOk(req, res, await agentTransport.listReleaseManifests());
    }
  );

  app.post(
    '/api/v1/security/agent-releases',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      const parsed = validateWithZod(releaseManifestSchema, req.body ?? {});
      if (!parsed.ok) {
        h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
        return;
      }

      try {
        try {
          await assertSafeOutboundUrl(parsed.data.downloadUrl);
        } catch (urlErr) {
          const msg = urlErr instanceof Error ? urlErr.message : 'Invalid URL';
          if (msg.startsWith('Blocked') || msg.startsWith('SSRF') || msg.startsWith('Invalid')) {
            throw urlErr;
          }
        }
        const manifest = await agentTransport.publishReleaseManifest({
          version: parsed.data.version,
          platform: parsed.data.platform,
          arch: parsed.data.arch,
          downloadUrl: parsed.data.downloadUrl,
          sha256: parsed.data.sha256,
          notes: parsed.data.notes,
          mandatory: parsed.data.mandatory,
          createdBy: req.actor!.email,
        });

        await store.appendAudit({
          actorId: req.actor!.id,
          actorEmail: req.actor!.email,
          action: 'AGENT_RELEASE_PUBLISHED',
          resourceType: 'agent_release',
          resourceId: manifest.id,
          details: {
            version: manifest.version,
            platform: manifest.platform,
            arch: manifest.arch,
            sha256: manifest.sha256,
          },
          ipAddress: req.ip,
        });

        h.sendOk(req, res, manifest, undefined, 201);
      } catch (err) {
        h.sendErr(req, res, 400, 'INVALID_RELEASE', err instanceof Error ? err.message : 'Invalid release manifest');
      }
    }
  );

  // ==================== ED25519 ASYMMETRIC SIGNING KEY & AGENT mTLS POLICY ====================
  app.get(
    '/api/v1/security/agent-signing-key',
    h.authenticate,
    h.requirePermission('security:read'),
    async (req, res) => {
      h.sendOk(req, res, await agentTransport.ed25519.getPublicKeyInfo());
    }
  );

  app.post(
    '/api/v1/security/agent-signing-key/rotate',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      try {
        const nextKey = await agentTransport.ed25519.rotateKeypair();
        await store.appendAudit({
          actorId: req.actor!.id,
          actorEmail: req.actor!.email,
          action: 'AGENT_ED25519_KEY_ROTATED',
          resourceType: 'security',
          resourceId: nextKey.publicKeyId,
          details: { algorithm: nextKey.algorithm, publicKeyId: nextKey.publicKeyId },
          ipAddress: req.ip,
        });
        h.sendOk(req, res, nextKey);
      } catch (err) {
        h.sendErr(req, res, 400, 'KEY_ROTATION_FAILED', err instanceof Error ? err.message : 'Rotation failed');
      }
    }
  );

  app.get(
    '/api/v1/security/agent-mtls',
    h.authenticate,
    h.requirePermission('security:read'),
    async (req, res) => {
      h.sendOk(req, res, await agentTransport.getMtlsPolicy());
    }
  );

  app.put(
    '/api/v1/security/agent-mtls',
    h.authenticate,
    h.requirePermission('security:write'),
    async (req, res) => {
      const parsed = validateWithZod(agentMtlsPolicySchema, req.body ?? {});
      if (!parsed.ok) {
        h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
        return;
      }
      const updated = await agentTransport.updateMtlsPolicy(parsed.data);
      await store.appendAudit({
        actorId: req.actor!.id,
        actorEmail: req.actor!.email,
        action: 'AGENT_MTLS_POLICY_UPDATED',
        resourceType: 'security',
        resourceId: 'agent_mtls',
        details: {
          mode: updated.mode,
          allowedFingerprintsCount: updated.allowedFingerprints.length,
          trustProxyHeader: updated.trustProxyHeader,
        },
        ipAddress: req.ip,
      });
      h.sendOk(req, res, updated);
    }
  );

  // ==================== AGENT-AUTHENTICATED SIGNED UPDATE VERIFICATION ====================
  app.get('/api/v1/agents/releases/:manifestId/verify', authenticateAgent, async (req, res) => {
    const manifests = await agentTransport.listReleaseManifests();
    const found = manifests.find((m) => m.id === routeParam(req, 'manifestId'));
    if (!found) {
      h.sendErr(req, res, 404, 'NOT_FOUND', 'Release manifest not found');
      return;
    }
    const [valid, keyInfo] = await Promise.all([
      agentTransport.verifyReleaseManifestSignature(found),
      agentTransport.ed25519.getPublicKeyInfo(),
    ]);
    h.sendOk(req, res, {
      id: found.id,
      version: found.version,
      sha256: found.sha256,
      ed25519Signature: found.ed25519Signature,
      publicKeyId: found.publicKeyId ?? keyInfo.publicKeyId,
      publicKeyPem: keyInfo.publicKeyPem,
      valid,
    });
  });

  app.post('/api/v1/agents/update-status', authenticateAgent, async (req, res) => {
    const agent = (req as Request & { remoteAgent?: RemoteAgentRecord }).remoteAgent!;
    const parsed = validateWithZod(agentUpdateStatusSchema, req.body ?? {});
    if (!parsed.ok) {
      h.sendErr(req, res, 400, 'VALIDATION_ERROR', parsed.message, parsed.issues);
      return;
    }

    if (parsed.data.runnerVersion) {
      await store.repos.operations.updateRemoteAgent(agent.id, {
        runnerVersion: parsed.data.runnerVersion,
        updateStatus: parsed.data.updateStatus,
      });
    } else {
      await agentTransport.updateAgentConfig(agent.id, { updateStatus: parsed.data.updateStatus });
    }

    await store.appendAudit({
      actorId: agent.id,
      actorEmail: `agent:${agent.name}`,
      action: 'REMOTE_AGENT_UPDATE_STATUS',
      resourceType: 'remote_agent',
      resourceId: agent.id,
      details: {
        updateStatus: parsed.data.updateStatus,
        runnerVersion: parsed.data.runnerVersion ?? agent.runnerVersion,
      },
      ipAddress: req.ip,
    });

    h.sendOk(req, res, { ok: true, agentId: agent.id, updateStatus: parsed.data.updateStatus });
  });
}
