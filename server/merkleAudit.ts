import crypto from 'node:crypto';
import { computeAuditRecordHash } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { AuditMerkleBatchRecord } from './types.js';

/**
 * Deterministic binary SHA-256 Merkle tree root over an ordered list of leaf hashes.
 */
export function computeSha256MerkleRoot(leafHashes: string[]): string {
  if (leafHashes.length === 0) {
    return crypto.createHash('sha256').update('EMPTY_MERKLE_BATCH', 'utf8').digest('hex');
  }
  let level = [...leafHashes];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(crypto.createHash('sha256').update(`${left}:${right}`, 'utf8').digest('hex'));
    }
    level = next;
  }
  return level[0];
}

export interface AuditMerkleVerificationReport {
  ok: boolean;
  totalAuditRows: number;
  totalMerkleBatches: number;
  sealedRecords: number;
  unsealedCount: number;
  latestRoot: string;
  chainValid: boolean;
  merkleValid: boolean;
  brokenAuditId: number | null;
  brokenBatchId: string | null;
}

/**
 * Hybrid Merkle-Batch Audit Anchoring service.
 * Groups high-frequency audit events into tamper-evident SHA-256 Merkle tree batches chained
 * sequentially (`prev_batch_hash -> merkle_root`), enabling high throughput without losing
 * cryptographic non-repudiation or backward compatibility with row-level audit verification.
 */
export class AuditMerkleService {
  constructor(private readonly store: ControlPlaneDb) {}

  public sealPendingBatch(maxBatchLeaves = 500): AuditMerkleBatchRecord | null {
    const lastBatch = this.store.db
      .prepare('SELECT id, last_audit_id, merkle_root FROM audit_merkle_batches ORDER BY last_audit_id DESC LIMIT 1')
      .get() as { id: string; last_audit_id: number; merkle_root: string } | undefined;

    const afterId = lastBatch ? Number(lastBatch.last_audit_id) : 0;
    const prevBatchHash = lastBatch ? String(lastBatch.merkle_root) : 'GENESIS_MERKLE';

    const rows = this.store.db
      .prepare('SELECT id, record_hash FROM audit_logs WHERE id > ? ORDER BY id ASC LIMIT ?')
      .all(afterId, maxBatchLeaves) as Array<{ id: number; record_hash: string }>;

    if (rows.length === 0) return null;

    const leafHashes = rows.map((r) => String(r.record_hash));
    const treeRoot = computeSha256MerkleRoot(leafHashes);
    const chainedRoot = crypto
      .createHash('sha256')
      .update(`${prevBatchHash}|${rows[0].id}|${rows[rows.length - 1].id}|${rows.length}|${treeRoot}`, 'utf8')
      .digest('hex');

    const record: AuditMerkleBatchRecord = {
      id: `mb_${crypto.randomBytes(6).toString('hex')}`,
      firstAuditId: Number(rows[0].id),
      lastAuditId: Number(rows[rows.length - 1].id),
      leafCount: rows.length,
      merkleRoot: chainedRoot,
      prevBatchHash,
      createdAt: new Date().toISOString(),
    };

    this.store.db
      .prepare(
        `INSERT INTO audit_merkle_batches (id, first_audit_id, last_audit_id, leaf_count, merkle_root, prev_batch_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.firstAuditId,
        record.lastAuditId,
        record.leafCount,
        record.merkleRoot,
        record.prevBatchHash,
        record.createdAt
      );

    return record;
  }

  public listBatches(limit = 25): AuditMerkleBatchRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM audit_merkle_batches ORDER BY last_audit_id DESC LIMIT ?')
      .all(Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      firstAuditId: Number(r.first_audit_id),
      lastAuditId: Number(r.last_audit_id),
      leafCount: Number(r.leaf_count),
      merkleRoot: String(r.merkle_root),
      prevBatchHash: String(r.prev_batch_hash),
      createdAt: String(r.created_at),
    }));
  }

  public verifyFullIntegrity(): AuditMerkleVerificationReport {
    const allAuditRows = this.store.db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all() as Array<{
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

    let expectedRowPrev = 'GENESIS_00000000000000000000000000000000000000000000000000000000';
    let brokenAuditId: number | null = null;
    for (const row of allAuditRows) {
      if (row.prev_hash !== expectedRowPrev) {
        brokenAuditId = Number(row.id);
        break;
      }
      const recomputedRow = computeAuditRecordHash(row.prev_hash, {
        ts: row.ts,
        actorId: row.actor_id,
        actorEmail: row.actor_email,
        action: row.action,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        detailsJson: row.details_json,
        ipAddress: row.ip_address,
      });
      if (recomputedRow !== row.record_hash) {
        brokenAuditId = Number(row.id);
        break;
      }
      expectedRowPrev = row.record_hash;
    }

    const batches = this.store.db
      .prepare('SELECT * FROM audit_merkle_batches ORDER BY first_audit_id ASC')
      .all() as Array<{
      id: string;
      first_audit_id: number;
      last_audit_id: number;
      leaf_count: number;
      merkle_root: string;
      prev_batch_hash: string;
    }>;

    let expectedPrev = 'GENESIS_MERKLE';
    let brokenBatchId: string | null = null;
    let lastSealedId = 0;
    let sealedRecords = 0;

    for (const b of batches) {
      if (b.prev_batch_hash !== expectedPrev) {
        brokenBatchId = b.id;
        break;
      }
      const leaves = this.store.db
        .prepare('SELECT id, record_hash FROM audit_logs WHERE id >= ? AND id <= ? ORDER BY id ASC')
        .all(b.first_audit_id, b.last_audit_id) as Array<{ id: number; record_hash: string }>;

      if (leaves.length !== Number(b.leaf_count)) {
        brokenBatchId = b.id;
        break;
      }

      const treeRoot = computeSha256MerkleRoot(leaves.map((l) => String(l.record_hash)));
      const recomputed = crypto
        .createHash('sha256')
        .update(`${b.prev_batch_hash}|${b.first_audit_id}|${b.last_audit_id}|${b.leaf_count}|${treeRoot}`, 'utf8')
        .digest('hex');

      if (recomputed !== b.merkle_root) {
        brokenBatchId = b.id;
        break;
      }

      // If row-level tampering occurred inside this sealed range, flag this batch as compromised too
      if (brokenAuditId !== null && brokenAuditId >= Number(b.first_audit_id) && brokenAuditId <= Number(b.last_audit_id)) {
        brokenBatchId = b.id;
        break;
      }

      expectedPrev = b.merkle_root;
      lastSealedId = Math.max(lastSealedId, Number(b.last_audit_id));
      sealedRecords += Number(b.leaf_count);
    }

    const unsealedRow = this.store.db
      .prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE id > ?')
      .get(lastSealedId) as { c: number };

    const chainValid = brokenAuditId === null;
    const merkleValid = brokenBatchId === null;
    return {
      ok: chainValid && merkleValid,
      totalAuditRows: allAuditRows.length,
      totalMerkleBatches: batches.length,
      sealedRecords,
      unsealedCount: Number(unsealedRow?.c ?? 0),
      latestRoot: batches.length > 0 ? batches[batches.length - 1].merkle_root : 'GENESIS_MERKLE',
      chainValid,
      merkleValid,
      brokenAuditId,
      brokenBatchId,
    };
  }
}
