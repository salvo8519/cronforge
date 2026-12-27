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

      const result = await store.repos.security.listAuditPaginated({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        actorEmail: actor || undefined,
        action: action || undefined,
        resourceType: resourceType || undefined,
        search: search || undefined,
      });

      const totalPages = Math.max(1, Math.ceil(result.total / pageSize));

      h.sendOk(
        req,
        res,
        result.items.map((r) => ({
          id: r.id,
          ts: r.ts,
          actorId: r.actorId,
          actorEmail: r.actorEmail,
          action: r.action,
          resourceType: r.resourceType,
          resourceId: r.resourceId,
          details: JSON.parse(r.detailsJson || '{}'),
          ipAddress: r.ipAddress,
          prevHash: r.prevHash,
          recordHash: r.recordHash,
        })),
        {
          page,
          pageSize,
          total: result.total,
          totalPages,
        }
      );
    } catch (err) {
      h.sendErr(req, res, 500, 'AUDIT_QUERY_FAILED', err instanceof Error ? err.message : 'Failed to query audit log');
    }
  });

  app.get('/api/v1/audit/verify', h.authenticate, h.requirePermission('audit:read'), async (req, res) => {
    const rows = await store.repos.security.listAllAuditAsc();

    let expectedPrev = 'GENESIS_00000000000000000000000000000000000000000000000000000000';
    let brokenAtId: number | null = null;
    let reason: string | null = null;

    for (const row of rows) {
      if (row.prevHash !== expectedPrev) {
        brokenAtId = row.id;
        reason = 'prev_hash mismatch against predecessor record_hash';
        break;
      }
      const recomputed = computeAuditRecordHash(row.prevHash, {
        ts: row.ts,
        actorId: row.actorId,
        actorEmail: row.actorEmail,
        action: row.action,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        detailsJson: row.detailsJson,
        ipAddress: row.ipAddress,
      });
      if (recomputed !== row.recordHash) {
        brokenAtId = row.id;
        reason = 'record_hash cryptographic digest mismatch (tampering detected)';
        break;
      }
      expectedPrev = row.recordHash;
    }

    const merkleReport = await merkleAudit.verifyFullIntegrity();
    h.sendOk(req, res, {
      valid: brokenAtId === null && merkleReport.merkleValid,
      totalRecords: rows.length,
      headHash: rows.length > 0 ? rows[rows.length - 1].recordHash : expectedPrev,
      brokenAtId,
      reason,
      merkle: merkleReport,
      verifiedAt: new Date().toISOString(),
    });
  });

  app.get('/api/v1/audit/merkle', h.authenticate, h.requirePermission('audit:read'), async (req, res) => {
    const [batches, integrity] = await Promise.all([
      merkleAudit.listBatches(30),
      merkleAudit.verifyFullIntegrity(),
    ]);
    h.sendOk(req, res, { batches, integrity });
  });

  app.post('/api/v1/audit/merkle/seal', h.authenticate, h.requirePermission('security:write'), async (req, res) => {
    const sealed = await merkleAudit.sealPendingBatch(500);
    const integrity = await merkleAudit.verifyFullIntegrity();
    h.sendOk(req, res, {
      sealedBatch: sealed,
      integrity,
    });
  });
}
