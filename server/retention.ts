import type { ControlPlaneDb } from './db.js';
import type { RetentionPolicyConfig } from './types.js';

export interface RetentionPruneReport {
  ranAt: string;
  prunedSessions: number;
  prunedRunLogs: number;
  prunedJobRuns: number;
  prunedWebhookDeliveries: number;
  prunedEnrollmentTokens: number;
  totalPruned: number;
}

const DEFAULT_RETENTION_POLICY: RetentionPolicyConfig = {
  enabled: true,
  runLogsDays: 30,
  jobRunsDays: 90,
  webhookDeliveriesDays: 30,
  sweepIntervalMinutes: 60,
};

export class RetentionService {
  private lastReport: RetentionPruneReport | null = null;

  constructor(private readonly store: ControlPlaneDb) {}

  public async getPolicy(): Promise<RetentionPolicyConfig> {
    const raw = await this.store.getSetting<Partial<RetentionPolicyConfig>>('retention', DEFAULT_RETENTION_POLICY);
    return {
      enabled: raw.enabled !== false,
      runLogsDays: clampDays(raw.runLogsDays, DEFAULT_RETENTION_POLICY.runLogsDays, 1, 3650),
      jobRunsDays: clampDays(raw.jobRunsDays, DEFAULT_RETENTION_POLICY.jobRunsDays, 1, 3650),
      webhookDeliveriesDays: clampDays(
        raw.webhookDeliveriesDays,
        DEFAULT_RETENTION_POLICY.webhookDeliveriesDays,
        1,
        3650
      ),
      sweepIntervalMinutes: clampDays(
        raw.sweepIntervalMinutes,
        DEFAULT_RETENTION_POLICY.sweepIntervalMinutes,
        5,
        1440
      ),
    };
  }

  public async updatePolicy(
    patch: Partial<RetentionPolicyConfig>,
    actor?: { id: string; email: string; ip?: string }
  ): Promise<RetentionPolicyConfig> {
    const current = await this.getPolicy();
    const next: RetentionPolicyConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      runLogsDays: clampDays(patch.runLogsDays, current.runLogsDays, 1, 3650),
      jobRunsDays: clampDays(patch.jobRunsDays, current.jobRunsDays, 1, 3650),
      webhookDeliveriesDays: clampDays(patch.webhookDeliveriesDays, current.webhookDeliveriesDays, 1, 3650),
      sweepIntervalMinutes: clampDays(patch.sweepIntervalMinutes, current.sweepIntervalMinutes, 5, 1440),
    };
    await this.store.setSetting('retention', next);
    if (actor) {
      await this.store.appendAudit({
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'RETENTION_POLICY_UPDATED',
        resourceType: 'retention',
        resourceId: 'retention',
        details: { ...next },
        ipAddress: actor.ip,
      });
    }
    return next;
  }

  public getLastReport(): RetentionPruneReport | null {
    return this.lastReport;
  }

  /**
   * Executes transactional retention pruning across expired sessions, run logs, completed job runs,
   * webhook deliveries, and enrollment tokens while preserving open DLQ failures.
   */
  public async runPrune(
    actor?: { id: string; email: string; ip?: string },
    options?: { force?: boolean }
  ): Promise<RetentionPruneReport> {
    const policy = await this.getPolicy();
    const now = new Date();
    const nowIso = now.toISOString();

    if (!policy.enabled && !options?.force) {
      return {
        ranAt: nowIso,
        prunedSessions: 0,
        prunedRunLogs: 0,
        prunedJobRuns: 0,
        prunedWebhookDeliveries: 0,
        prunedEnrollmentTokens: 0,
        totalPruned: 0,
      };
    }

    const res = await this.store.repos.operations.pruneExpiredData({
      now,
      logsCutoff: new Date(now.getTime() - policy.runLogsDays * 86_400_000),
      runsCutoff: new Date(now.getTime() - policy.jobRunsDays * 86_400_000),
      whCutoff: new Date(now.getTime() - policy.webhookDeliveriesDays * 86_400_000),
      enrollCutoff: new Date(now.getTime() - 7 * 86_400_000),
    });

    const totalPruned =
      res.prunedSessions +
      res.prunedRunLogs +
      res.prunedJobRuns +
      res.prunedWebhookDeliveries +
      res.prunedEnrollmentTokens;

    const report: RetentionPruneReport = {
      ranAt: nowIso,
      ...res,
      totalPruned,
    };
    this.lastReport = report;

    if (actor || totalPruned > 0) {
      await this.store.appendAudit({
        actorId: actor?.id ?? 'system',
        actorEmail: actor?.email ?? 'system@cronforge.io',
        action: 'RETENTION_PRUNE_EXECUTED',
        resourceType: 'retention',
        resourceId: 'retention',
        details: { ...report },
        ipAddress: actor?.ip,
      });
    }

    return report;
  }
}

function clampDays(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
