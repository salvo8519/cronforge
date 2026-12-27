import type { ClusterLeaderCoordinator } from './clusterLeader.js';
import { countMissedCronRuns, getNextCronRuns, type ScheduleFilterOptions } from './cron.js';
import type { ControlPlaneDb } from './db.js';
import type { JobExecutor } from './executor.js';
import { logger } from './logger.js';
import type { AuditMerkleService } from './merkleAudit.js';
import type { RetentionService } from './retention.js';
import type { BlackoutWindow, HolidayCalendarId, MisfirePolicy } from './types.js';
import type { WebhookService } from './webhooks.js';

function parseScheduleFilter(calendar?: string, blackoutJson?: string): ScheduleFilterOptions {
  const holidayCalendar: HolidayCalendarId =
    calendar === 'IT' || calendar === 'US' || calendar === 'EU' ? calendar : 'none';
  let blackoutWindows: BlackoutWindow[] = [];
  if (blackoutJson) {
    try {
      const parsed = JSON.parse(blackoutJson);
      if (Array.isArray(parsed)) blackoutWindows = parsed as BlackoutWindow[];
    } catch {
      blackoutWindows = [];
    }
  }
  return { holidayCalendar, blackoutWindows };
}

function normalizeMisfirePolicy(raw?: string): MisfirePolicy {
  if (raw === 'RUN_ONCE' || raw === 'CATCH_UP') return raw;
  return 'SKIP';
}

export class CronScheduler {
  private timer: NodeJS.Timeout | null = null;
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastRetentionRunMs = 0;

  constructor(
    private readonly store: ControlPlaneDb,
    private readonly executor: JobExecutor,
    private readonly leader?: ClusterLeaderCoordinator,
    private readonly webhooks?: WebhookService,
    private readonly retention?: RetentionService,
    private readonly merkleAudit?: AuditMerkleService
  ) {}

  public async start(): Promise<void> {
    if (this.timer) return;
    if (this.leader) {
      await this.leader.tryAcquireOrRenew();
      this.leader.start();
    }
    await this.executor.recoverOrphanedRuns();
    await this.recomputeNextRuns();

    const settings = await this.store.getSetting<{ enabled: boolean; pollIntervalSec: number }>('scheduler', {
      enabled: true,
      pollIntervalSec: 10,
    });
    const intervalMs = Math.max(5, settings.pollIntervalSec || 10) * 1000;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();

    // Background SRE & Data Governance maintenance loop (lease watchdog, webhook retries, retention)
    this.maintenanceTimer = setInterval(() => {
      void this.runMaintenanceTick();
    }, 15_000);
    this.maintenanceTimer.unref();
  }

  public async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
    if (this.leader) {
      await this.leader.stop();
    }
  }

  public async recomputeNextRuns(): Promise<void> {
    const jobs = await this.store.repos.jobs.listAllJobs();
    const now = new Date();

    for (const j of jobs) {
      if (j.status === 'PAUSED') {
        await this.store.repos.jobs.updateJob(j.id, { nextRunAt: null });
        continue;
      }
      try {
        const filter = parseScheduleFilter(j.holidayCalendar, j.blackoutWindowsJson);
        const nextIso = getNextCronRuns(j.cronExpression, 1, j.timezone, now, filter)[0] ?? null;
        await this.store.repos.jobs.updateJob(j.id, { nextRunAt: nextIso ? new Date(nextIso) : null });
      } catch {
        await this.store.repos.jobs.updateJob(j.id, { nextRunAt: null });
      }
    }
  }

  public async runMaintenanceTick(): Promise<{
    reapedLeases: number;
    retriedWebhooks: number;
    prunedRows: number;
  }> {
    if (this.leader && !this.leader.isLeader()) {
      return { reapedLeases: 0, retriedWebhooks: 0, prunedRows: 0 };
    }

    let reapedLeases = 0;
    let retriedWebhooks = 0;
    let prunedRows = 0;

    try {
      reapedLeases = await this.executor.reapExpiredRemoteLeases();
    } catch (err) {
      logger.error({ err }, 'Lease watchdog tick failed');
    }

    if (this.webhooks) {
      try {
        retriedWebhooks = await this.webhooks.processDueRetries();
      } catch (err) {
        logger.error({ err }, 'Webhook retry sweep failed');
      }
    }

    if (this.retention) {
      const policy = await this.retention.getPolicy();
      const intervalMs = Math.max(5, policy.sweepIntervalMinutes) * 60_000;
      if (policy.enabled && Date.now() - this.lastRetentionRunMs >= intervalMs) {
        this.lastRetentionRunMs = Date.now();
        try {
          const report = await this.retention.runPrune();
          prunedRows = report.totalPruned;
        } catch (err) {
          logger.error({ err }, 'Scheduled retention prune failed');
        }
      }
    }

    if (this.merkleAudit) {
      try {
        await this.merkleAudit.sealPendingBatch(500);
      } catch (err) {
        logger.error({ err }, 'Merkle audit batch seal failed');
      }
    }

    return { reapedLeases, retriedWebhooks, prunedRows };
  }

  public async tick(nowOverride?: Date): Promise<void> {
    if (this.ticking) return;
    if (this.leader && !this.leader.isLeader()) {
      await this.leader.tryAcquireOrRenew();
      if (!this.leader.isLeader()) return;
    }

    const settings = await this.store.getSetting<{ enabled: boolean }>('scheduler', { enabled: true });
    if (!settings.enabled) return;

    this.ticking = true;
    try {
      const now = nowOverride ?? new Date();
      const nowIso = now.toISOString();
      // Windowed indexed claim (max 500 per tick; uses FOR UPDATE SKIP LOCKED on PostgreSQL 18)
      const dueJobs = await this.store.repos.jobs.claimDueJobsWindow(nowIso, 500);

      for (const job of dueJobs) {
        const filter = parseScheduleFilter(job.holiday_calendar, job.blackout_windows_json);
        const nextIso = getNextCronRuns(job.cron_expression, 1, job.timezone, now, filter)[0] ?? null;
        await this.store.repos.jobs.updateJob(job.id, { nextRunAt: nextIso ? new Date(nextIso) : null });

        const scheduledMs = Date.parse(job.next_run_at);
        const delaySec = Number.isFinite(scheduledMs)
          ? Math.max(0, Math.floor((now.getTime() - scheduledMs) / 1000))
          : 0;
        const graceSec = Math.max(15, Number(job.misfire_grace_sec ?? 60));
        const misfirePolicy = normalizeMisfirePolicy(job.misfire_policy);
        const isMisfire = delaySec > graceSec;

        if (isMisfire && misfirePolicy === 'SKIP') {
          try {
            await this.store.appendAudit({
              actorId: 'scheduler',
              actorEmail: 'scheduler@cronforge.io',
              action: 'SCHEDULER_MISFIRE_SKIPPED',
              resourceType: 'job',
              resourceId: job.id,
              details: {
                scheduledAt: job.next_run_at,
                delaySec,
                graceSec,
                misfirePolicy: 'SKIP',
                nextRunAt: nextIso,
              },
            });
          } catch (err) {
            logger.warn({ err, jobId: job.id }, 'Failed appending SCHEDULER_MISFIRE_SKIPPED audit entry');
          }
          continue;
        }

        // Determine how many runs to fire (1 normally, 1 for RUN_ONCE, up to 5 missed slots for CATCH_UP)
        let runsToFire: Array<{ scheduledAt: string; misfireTag?: MisfirePolicy }> = [
          { scheduledAt: job.next_run_at, misfireTag: isMisfire ? 'RUN_ONCE' : undefined },
        ];

        if (isMisfire && misfirePolicy === 'CATCH_UP') {
          const missedSlots = countMissedCronRuns(job.cron_expression, job.next_run_at, now, job.timezone, filter, 5);
          runsToFire = (missedSlots.length > 0 ? missedSlots : [job.next_run_at]).map((slot) => ({
            scheduledAt: slot,
            misfireTag: 'CATCH_UP',
          }));
        }

        if (isMisfire) {
          try {
            await this.store.appendAudit({
              actorId: 'scheduler',
              actorEmail: 'scheduler@cronforge.io',
              action: misfirePolicy === 'CATCH_UP' ? 'SCHEDULER_MISFIRE_CATCH_UP' : 'SCHEDULER_MISFIRE_RUN_ONCE',
              resourceType: 'job',
              resourceId: job.id,
              details: {
                scheduledAt: job.next_run_at,
                delaySec,
                graceSec,
                misfirePolicy,
                replayedCount: runsToFire.length,
              },
            });
          } catch (err) {
            logger.warn({ err, jobId: job.id }, 'Failed appending scheduler misfire audit entry');
          }
        }

        for (const item of runsToFire) {
          try {
            await this.executor.triggerJob(job.id, {
              trigger: 'CRON',
              envOverrides: item.misfireTag
                ? {
                    CRONFORGE_MISFIRE_POLICY: item.misfireTag,
                    CRONFORGE_SCHEDULED_AT: item.scheduledAt,
                  }
                : undefined,
            });
          } catch (err) {
            const code = (err as Error & { code?: string })?.code;
            if (code === 'CONCURRENCY_CONFLICT') {
              break;
            }
            const message = err instanceof Error ? err.message : String(err);
            logger.error({ err, jobId: job.id }, 'Scheduler failed to trigger job');
            try {
              await this.store.appendAudit({
                actorId: 'scheduler',
                actorEmail: 'scheduler@cronforge.io',
                action: 'SCHEDULER_TRIGGER_ERROR',
                resourceType: 'job',
                resourceId: job.id,
                details: { error: message },
              });
            } catch (auditErr) {
              logger.warn({ err: auditErr, jobId: job.id }, 'Failed appending SCHEDULER_TRIGGER_ERROR audit entry');
            }
          }
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
