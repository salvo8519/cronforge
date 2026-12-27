import crypto from 'node:crypto';
import os from 'node:os';
import type { ControlPlaneDb } from './db.js';
import { logger } from './logger.js';
import type { ClusterLeaseStatus } from './types.js';

export const DEFAULT_COORDINATOR_LEASE = 'control-plane-coordinator';
const DEFAULT_LEASE_TTL_MS = 30_000;

/**
 * Coordinates leader election across single-node PGlite and multi-node PostgreSQL 18 deployments.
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
      dialect: 'postgres',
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

  public async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      await this.store.repos.operations.releaseLease(this.leaseName, this.nodeId);
    } catch (err) {
      logger.debug({ err, leaseName: this.leaseName, nodeId: this.nodeId }, 'Failed to release cluster lease during shutdown');
    }
    this.lastStatus = { ...this.lastStatus, isLeader: false };
  }

  public async tryAcquireOrRenew(): Promise<ClusterLeaseStatus> {
    try {
      const lease = await this.store.repos.operations.acquireOrRenewLease(this.leaseName, this.nodeId, this.ttlMs);
      this.lastStatus = {
        leaseName: this.leaseName,
        nodeId: this.nodeId,
        holderId: lease.holderId,
        isLeader: lease.isLeader,
        acquiredAt: lease.acquiredAt,
        expiresAt: lease.expiresAt,
        dialect: 'postgres',
      };
      return this.lastStatus;
    } catch (err) {
      logger.warn({ err, leaseName: this.leaseName, nodeId: this.nodeId }, 'Cluster leader lease renewal failed; failing closed');
      this.lastStatus = {
        ...this.lastStatus,
        isLeader: false,
        dialect: 'postgres',
      };
      return this.lastStatus;
    }
  }

  public isLeader(): boolean {
    if (!this.lastStatus.expiresAt) return false;
    return this.lastStatus.isLeader && new Date(this.lastStatus.expiresAt).getTime() > Date.now();
  }

  public getStatus(): ClusterLeaseStatus {
    return { ...this.lastStatus };
  }
}
