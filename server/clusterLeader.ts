import crypto from 'node:crypto';
import os from 'node:os';
import type { ControlPlaneDb } from './db.js';
import type { ClusterLeaseStatus } from './types.js';

export const DEFAULT_COORDINATOR_LEASE = 'control-plane-coordinator';
const DEFAULT_LEASE_TTL_MS = 30_000;

/**
 * Coordinates leader election across single-node SQLite (WAL) and multi-node PostgreSQL deployments.
 * Guarantees that only the current lease holder fires cron schedules, agent lease watchdogs,
 * webhook retry sweeps, and retention pruning jobs.
 */
export class ClusterLeaderCoordinator {
  public readonly nodeId: string;
  private timer: NodeJS.Timeout | null = null;
  private lastStatus: ClusterLeaseStatus;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly leaseName = DEFAULT_COORDINATOR_LEASE,
    private readonly ttlMs = DEFAULT_LEASE_TTL_MS,
    customNodeId?: string
  ) {
    this.nodeId =
      customNodeId?.trim() ||
      process.env.CRONFORGE_NODE_ID?.trim() ||
      `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

    this.lastStatus = {
      leaseName: this.leaseName,
      nodeId: this.nodeId,
      holderId: null,
      isLeader: false,
      acquiredAt: null,
      expiresAt: null,
      dialect: store.pgAdapter.isConfigured() ? 'postgres' : 'sqlite',
    };
  }

  public start(): void {
    if (this.timer) return;
    void this.tryAcquireOrRenew();
    const renewIntervalMs = Math.max(4_000, Math.floor(this.ttlMs / 3));
    this.timer = setInterval(() => {
      void this.tryAcquireOrRenew();
    }, renewIntervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.releaseSyncSqlite();
    if (this.store.pgAdapter.isConfigured()) {
      void this.store.pgAdapter.releaseLease(this.leaseName, this.nodeId).catch(() => {});
    }
  }

  public async tryAcquireOrRenew(): Promise<ClusterLeaseStatus> {
    if (this.store.pgAdapter.isConfigured()) {
      try {
        const pgLease = await this.store.pgAdapter.acquireOrRenewLease(this.leaseName, this.nodeId, this.ttlMs);
        this.lastStatus = {
          leaseName: this.leaseName,
          nodeId: this.nodeId,
          holderId: pgLease.holderId,
          isLeader: pgLease.isLeader,
          acquiredAt: pgLease.acquiredAt,
          expiresAt: pgLease.expiresAt,
          dialect: 'postgres',
        };
        return this.lastStatus;
      } catch {
        // If PostgreSQL is momentarily unreachable, fail closed for HA safety (do not double-fire)
        this.lastStatus = {
          ...this.lastStatus,
          isLeader: false,
          dialect: 'postgres',
        };
        return this.lastStatus;
      }
    }

    return this.acquireOrRenewSqlite();
  }

  public acquireOrRenewSqlite(): ClusterLeaseStatus {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + this.ttlMs).toISOString();

    const result = this.store.runInImmediateTransaction(() => {
      const existing = this.store.db
        .prepare('SELECT holder_id, acquired_at, expires_at FROM cluster_leases WHERE lease_name = ?')
        .get(this.leaseName) as { holder_id: string; acquired_at: string; expires_at: string } | undefined;

      if (!existing) {
        this.store.db
          .prepare('INSERT INTO cluster_leases (lease_name, holder_id, acquired_at, expires_at) VALUES (?, ?, ?, ?)')
          .run(this.leaseName, this.nodeId, nowIso, expiresIso);
        return {
          holderId: this.nodeId,
          acquiredAt: nowIso,
          expiresAt: expiresIso,
          isLeader: true,
        };
      }

      if (existing.holder_id === this.nodeId || existing.expires_at <= nowIso) {
        const acquiredAt = existing.holder_id === this.nodeId ? existing.acquired_at : nowIso;
        this.store.db
          .prepare('UPDATE cluster_leases SET holder_id = ?, acquired_at = ?, expires_at = ? WHERE lease_name = ?')
          .run(this.nodeId, acquiredAt, expiresIso, this.leaseName);
        return {
          holderId: this.nodeId,
          acquiredAt,
          expiresAt: expiresIso,
          isLeader: true,
        };
      }

      return {
        holderId: existing.holder_id,
        acquiredAt: existing.acquired_at,
        expiresAt: existing.expires_at,
        isLeader: false,
      };
    });

    this.lastStatus = {
      leaseName: this.leaseName,
      nodeId: this.nodeId,
      holderId: result.holderId,
      isLeader: result.isLeader,
      acquiredAt: result.acquiredAt,
      expiresAt: result.expiresAt,
      dialect: 'sqlite',
    };
    return this.lastStatus;
  }

  private releaseSyncSqlite(): void {
    try {
      this.store.db
        .prepare('DELETE FROM cluster_leases WHERE lease_name = ? AND holder_id = ?')
        .run(this.leaseName, this.nodeId);
    } catch {
      // ignore if DB already closed during shutdown
    }
  }

  public isLeader(): boolean {
    if (!this.lastStatus.expiresAt) {
      if (!this.store.pgAdapter.isConfigured()) {
        return this.acquireOrRenewSqlite().isLeader;
      }
      return false;
    }
    return this.lastStatus.isLeader && new Date(this.lastStatus.expiresAt).getTime() > Date.now();
  }

  public getStatus(): ClusterLeaseStatus {
    return { ...this.lastStatus };
  }
}
