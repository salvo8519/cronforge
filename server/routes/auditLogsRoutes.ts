import type { Express } from 'express';
import { computeAuditRecordHash } from '../crypto.js';
import type { ControlPlaneDb } from '../db.js';
import type { AuditMerkleService } from '../merkleAudit.js';
import type { RouteHelpers } from './asyncConnectorsDag.js';

export function registerAuditRoutes(
  app: Express,
  deps: { store: ControlPlaneDb; merkleAudit: AuditMerkleService },
  h: RouteHelpers
): void {
  const { store, merkleAudit } = deps;

  app.get('/api/v1/audit', h.authenticate, h.requirePermission('audit:read'), async (req, res) => {
    try {
      const actor = String(req.query.actor ?? '').trim();
      const action = String(req.query.action ?? '').trim().toUpperCase();
      const resourceTypeRaw = String(req.query.resourceType ?? '').trim().toLowerCase();
      const resourceType = resourceTypeRaw && resourceTypeRaw !== 'all' ? resourceTypeRaw : '';
      const search = String(req.query.search ?? req.query.q ?? '').trim();
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? req.query.limit ?? 50) || 50));

      const result = await store.repository.queryAuditPaginated({
        page,
        pageSize,
        actor: actor || undefined,
        action: action || undefined,
        resourceType: resourceType || undefined,
        search: search || undefined,
      });

      h.sendOk(
        req,
        res,
        result.items.map((r) => ({
          id: Number(r.id),
          ts: String(r.ts),
          actorId: String(r.actor_id),
          actorEmail: String(r.actor_email),
          action: String(r.action),
          resourceType: String(r.resource_type),
          resourceId: String(r.resource_id),
          details: JSON.parse(String(r.details_json ?? '{}')),
          ipAddress: String(r.ip_address),
          prevHash: String(r.prev_hash),
          recordHash: String(r.record_hash),
        })),
        {
          page: result.page,
          pageSize: result.pageSize,
          total: result.total,
          totalPages: result.totalPages,
        }
      );
    } catch (err) {
      h.sendErr(req, res, 500, 'AUDIT_QUERY_FAILED', err instanceof Error ? err.message : 'Failed to query audit log');
    }
  });

  app.get('/api/v1/audit/verify', h.authenticate, h.requirePermission('audit:read'), (req, res) => {
    const rows = store.db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all() as Array<{
      id: number;
      ts: string;
      actor_id: string;
      actor_email: string;
      action: string;
      resource_type: string;
      resource_id: string;
      details_json: string;
      ip_address: string;
      prev_hash: string;
      record_hash: string;
    }>;

    let expectedPrev = 'GENESIS_00000000000000000000000000000000000000000000000000000000';
    let brokenAtId: number | null = null;
    let reason: string | null = null;

    for (const row of rows) {
      if (row.prev_hash !== expectedPrev) {
        brokenAtId = row.id;
        reason = 'prev_hash mismatch against predecessor record_hash';
        break;
      }
      const recomputed = computeAuditRecordHash(row.prev_hash, {
        ts: row.ts,
        actorId: row.actor_id,
        actorEmail: row.actor_email,
        action: row.action,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        detailsJson: row.details_json,
        ipAddress: row.ip_address,
      });
      if (recomputed !== row.record_hash) {
        brokenAtId = row.id;
        reason = 'record_hash cryptographic digest mismatch (tampering detected)';
        break;
      }
      expectedPrev = row.record_hash;
    }

    const merkleReport = merkleAudit.verifyFullIntegrity();
    h.sendOk(req, res, {
      valid: brokenAtId === null && merkleReport.merkleValid,
      totalRecords: rows.length,
      headHash: rows.length > 0 ? rows[rows.length - 1].record_hash : expectedPrev,
      brokenAtId,
      reason,
      merkle: merkleReport,
      verifiedAt: new Date().toISOString(),
    });
  });

  app.get('/api/v1/audit/merkle', h.authenticate, h.requirePermission('audit:read'), (req, res) => {
    const batches = merkleAudit.listBatches(30);
    const integrity = merkleAudit.verifyFullIntegrity();
    h.sendOk(req, res, { batches, integrity });
  });

  app.post('/api/v1/audit/merkle/seal', h.authenticate, h.requirePermission('security:write'), (req, res) => {
    const sealed = merkleAudit.sealPendingBatch(500);
    const integrity = merkleAudit.verifyFullIntegrity();
    h.sendOk(req, res, {
      sealedBatch: sealed,
      integrity,
    });
  });
}
