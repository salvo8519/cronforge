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

const PRUNE_BATCH_SIZE = 500;

export class RetentionService {
  private lastReport: RetentionPruneReport | null = null;

  constructor(private readonly store: ControlPlaneDb) {}

  public getPolicy(): RetentionPolicyConfig {
    const raw = this.store.getSetting<Partial<RetentionPolicyConfig>>('retention', DEFAULT_RETENTION_POLICY);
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

  public updatePolicy(
    patch: Partial<RetentionPolicyConfig>,
    actor?: { id: string; email: string; ip?: string }
  ): RetentionPolicyConfig {
    const current = this.getPolicy();
    const next: RetentionPolicyConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      runLogsDays: clampDays(patch.runLogsDays, current.runLogsDays, 1, 3650),
      jobRunsDays: clampDays(patch.jobRunsDays, current.jobRunsDays, 1, 3650),
      webhookDeliveriesDays: clampDays(patch.webhookDeliveriesDays, current.webhookDeliveriesDays, 1, 3650),
      sweepIntervalMinutes: clampDays(patch.sweepIntervalMinutes, current.sweepIntervalMinutes, 5, 1440),
    };
    this.store.setSetting('retention', next);
    if (actor) {
      this.store.appendAudit({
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
   * Executes bounded batch pruning so high-growth tables never starve the SQLite WAL lock
   * or cause unbounded disk growth in production.
   */
  public runPrune(
    actor?: { id: string; email: string; ip?: string },
    options?: { force?: boolean }
  ): RetentionPruneReport {
    const policy = this.getPolicy();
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

    const logsCutoff = new Date(now.getTime() - policy.runLogsDays * 86_400_000).toISOString();
    const runsCutoff = new Date(now.getTime() - policy.jobRunsDays * 86_400_000).toISOString();
    const whCutoff = new Date(now.getTime() - policy.webhookDeliveriesDays * 86_400_000).toISOString();
    const enrollCutoff = new Date(now.getTime() - 7 * 86_400_000).toISOString();

    const prunedSessions = this.deleteInBatches(
      `DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at < ? LIMIT ${PRUNE_BATCH_SIZE})`,
      nowIso
    );

    const prunedRunLogs = this.deleteInBatches(
      `DELETE FROM job_run_logs WHERE id IN (SELECT id FROM job_run_logs WHERE ts < ? LIMIT ${PRUNE_BATCH_SIZE})`,
      logsCutoff
    );

    // Keep any run referenced by an unreplayed DLQ item so operators can always inspect/replay open failures
    const prunedJobRuns = this.deleteInBatches(
      `DELETE FROM job_runs
       WHERE id IN (
         SELECT r.id FROM job_runs r
         WHERE r.status NOT IN ('QUEUED', 'RUNNING')
           AND r.started_at < ?
           AND NOT EXISTS (SELECT 1 FROM job_dlq d WHERE d.run_id = r.id AND d.replayed = 0)
         LIMIT ${PRUNE_BATCH_SIZE}
       )`,
      runsCutoff
    );

    const prunedWebhookDeliveries = this.deleteInBatches(
      `DELETE FROM webhook_deliveries
       WHERE id IN (
         SELECT id FROM webhook_deliveries
         WHERE created_at < ? AND (success = 1 OR next_retry_at IS NULL)
         LIMIT ${PRUNE_BATCH_SIZE}
       )`,
      whCutoff
    );

    const prunedEnrollmentTokens = this.deleteInBatches(
      `DELETE FROM agent_enrollment_tokens
       WHERE id IN (
         SELECT id FROM agent_enrollment_tokens
         WHERE (used_at IS NOT NULL AND used_at < ?) OR expires_at < ?
         LIMIT ${PRUNE_BATCH_SIZE}
       )`,
      enrollCutoff,
      enrollCutoff
    );

    const totalPruned =
      prunedSessions + prunedRunLogs + prunedJobRuns + prunedWebhookDeliveries + prunedEnrollmentTokens;

    const report: RetentionPruneReport = {
      ranAt: nowIso,
      prunedSessions,
      prunedRunLogs,
      prunedJobRuns,
      prunedWebhookDeliveries,
      prunedEnrollmentTokens,
      totalPruned,
    };
    this.lastReport = report;

    if (actor || totalPruned > 0) {
      this.store.appendAudit({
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

  private deleteInBatches(sql: string, ...params: Array<string | number>): number {
    let total = 0;
    const stmt = this.store.db.prepare(sql);
    for (let batch = 0; batch < 20; batch += 1) {
      const res = stmt.run(...params);
      const changed = Number(res.changes ?? 0);
      total += changed;
      if (changed < PRUNE_BATCH_SIZE) break;
    }
    return total;
  }
}

function clampDays(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
