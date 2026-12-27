import crypto from 'node:crypto';
import { computeAuditRecordHash } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { AuditMerkleBatchRecord } from './types.js';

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

export class AuditMerkleService {
  constructor(private readonly store: ControlPlaneDb) {}

  public async sealPendingBatch(maxBatchLeaves = 500): Promise<AuditMerkleBatchRecord | null> {
    const lastBatch = await this.store.repos.security.getLatestMerkleBatch();
    const afterId = lastBatch ? Number(lastBatch.lastAuditId) : 0;
    const prevBatchHash = lastBatch ? String(lastBatch.merkleRoot) : 'GENESIS_MERKLE';

    const rows = await this.store.repos.security.listAuditAfter(afterId, maxBatchLeaves);
    if (rows.length === 0) return null;

    const leafHashes = rows.map((r) => r.recordHash);
    const treeRoot = computeSha256MerkleRoot(leafHashes);
    const chainedRoot = crypto
      .createHash('sha256')
      .update(`${prevBatchHash}|${rows[0].id}|${rows[rows.length - 1].id}|${rows.length}|${treeRoot}`, 'utf8')
      .digest('hex');

    const now = new Date();
    const record: AuditMerkleBatchRecord = {
      id: `mb_${crypto.randomBytes(6).toString('hex')}`,
      firstAuditId: Number(rows[0].id),
      lastAuditId: Number(rows[rows.length - 1].id),
      leafCount: rows.length,
      merkleRoot: chainedRoot,
      prevBatchHash,
      createdAt: now.toISOString(),
    };

    await this.store.repos.security.insertMerkleBatch({
      id: record.id,
      firstAuditId: record.firstAuditId,
      lastAuditId: record.lastAuditId,
      leafCount: record.leafCount,
      merkleRoot: record.merkleRoot,
      prevBatchHash: record.prevBatchHash,
      createdAt: now,
    });

    return record;
  }

  public async listBatches(limit = 25): Promise<AuditMerkleBatchRecord[]> {
    const rows = await this.store.repos.security.listMerkleBatches(Math.min(100, Math.max(1, limit)));
    return rows.map((r) => ({
      id: r.id,
      firstAuditId: Number(r.firstAuditId),
      lastAuditId: Number(r.lastAuditId),
      leafCount: Number(r.leafCount),
      merkleRoot: r.merkleRoot,
      prevBatchHash: r.prevBatchHash,
      createdAt: r.createdAt,
    }));
  }

  public async verifyFullIntegrity(): Promise<AuditMerkleVerificationReport> {
    const allAuditRows = await this.store.repos.security.listAllAuditAsc();

    let expectedRowPrev = 'GENESIS_00000000000000000000000000000000000000000000000000000000';
    let brokenAuditId: number | null = null;
    for (const row of allAuditRows) {
      if (row.prevHash !== expectedRowPrev) {
        brokenAuditId = Number(row.id);
        break;
      }
      const recomputedRow = computeAuditRecordHash(row.prevHash, {
        ts: row.ts,
        actorId: row.actorId,
        actorEmail: row.actorEmail,
        action: row.action,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        detailsJson: row.detailsJson,
        ipAddress: row.ipAddress,
      });
      if (recomputedRow !== row.recordHash) {
        brokenAuditId = Number(row.id);
        break;
      }
      expectedRowPrev = row.recordHash;
    }

    const batches = await this.store.repos.security.listAllMerkleBatchesAsc();
    let expectedPrev = 'GENESIS_MERKLE';
    let brokenBatchId: string | null = null;
    let lastSealedId = 0;
    let sealedRecords = 0;

    for (const b of batches) {
      if (b.prevBatchHash !== expectedPrev) {
        brokenBatchId = b.id;
        break;
      }
      const leaves = await this.store.repos.security.listAuditRange(b.firstAuditId, b.lastAuditId);
      if (leaves.length !== Number(b.leafCount)) {
        brokenBatchId = b.id;
        break;
      }

      const treeRoot = computeSha256MerkleRoot(leaves.map((l) => l.recordHash));
      const recomputed = crypto
        .createHash('sha256')
        .update(`${b.prevBatchHash}|${b.firstAuditId}|${b.lastAuditId}|${b.leafCount}|${treeRoot}`, 'utf8')
        .digest('hex');

      if (recomputed !== b.merkleRoot) {
        brokenBatchId = b.id;
        break;
      }

      if (brokenAuditId !== null && brokenAuditId >= Number(b.firstAuditId) && brokenAuditId <= Number(b.lastAuditId)) {
        brokenBatchId = b.id;
        break;
      }

      expectedPrev = b.merkleRoot;
      lastSealedId = Math.max(lastSealedId, Number(b.lastAuditId));
      sealedRecords += Number(b.leafCount);
    }

    const unsealedCount = await this.store.repos.security.countAuditAfter(lastSealedId);
    const chainValid = brokenAuditId === null;
    const merkleValid = brokenBatchId === null;

    return {
      ok: chainValid && merkleValid,
      totalAuditRows: allAuditRows.length,
      totalMerkleBatches: batches.length,
      sealedRecords,
      unsealedCount,
      latestRoot: batches.length > 0 ? batches[batches.length - 1].merkleRoot : 'GENESIS_MERKLE',
      chainValid,
      merkleValid,
      brokenAuditId,
      brokenBatchId,
    };
  }
}
