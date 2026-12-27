import { and, asc, desc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import type { DatabaseHandle } from '../client.js';
import {
  jobConcurrencyLocks,
  jobDlq,
  jobRunLogs,
  jobRuns,
  jobs,
  jobVersions,
} from '../schema/index.js';

export type JobRow = Omit<
  typeof jobs.$inferSelect,
  'nextRunAt' | 'lastRunAt' | 'createdAt' | 'updatedAt'
> & {
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type JobRunRow = Omit<typeof jobRuns.$inferSelect, 'startedAt' | 'finishedAt'> & {
  startedAt: string;
  finishedAt: string | null;
};

function mapJob(r: typeof jobs.$inferSelect): JobRow {
  return {
    ...r,
    nextRunAt: r.nextRunAt ? r.nextRunAt.toISOString() : null,
    lastRunAt: r.lastRunAt ? r.lastRunAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapRun(r: typeof jobRuns.$inferSelect): JobRunRow {
  return {
    ...r,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
  };
}

export class JobsRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  // ==================== JOBS ====================

  public async listAllJobs(): Promise<JobRow[]> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(jobs).orderBy(desc(jobs.updatedAt));
      return rows.map(mapJob);
    });
  }

  public async listJobsPaginated(params: {
    limit: number;
    offset: number;
    status?: string;
    runtime?: string;
    search?: string;
    tag?: string;
  }): Promise<{ items: JobRow[]; total: number }> {
    return this.handle.withAppTransaction(async (tx) => {
      const conditions = [];
      if (params.status) conditions.push(eq(jobs.status, params.status));
      if (params.runtime) conditions.push(eq(jobs.runtime, params.runtime));
      if (params.tag) {
        const pattern = `%"${params.tag}"%`;
        conditions.push(sql`${jobs.tagsJson} ILIKE ${pattern}`);
      }
      if (params.search) {
        const pattern = `%${params.search}%`;
        conditions.push(
          sql`(${jobs.name} ILIKE ${pattern} OR ${jobs.slug} ILIKE ${pattern} OR ${jobs.description} ILIKE ${pattern} OR ${jobs.tagsJson} ILIKE ${pattern})`
        );
      }
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const [countRows, rows] = await Promise.all([
        tx.select({ count: sql<number>`count(*)::int` }).from(jobs).where(whereClause),
        tx
          .select()
          .from(jobs)
          .where(whereClause)
          .orderBy(desc(jobs.updatedAt))
          .limit(params.limit)
          .offset(params.offset),
      ]);
      return {
        total: Number(countRows[0]?.count ?? 0),
        items: rows.map(mapJob),
      };
    });
  }

  public async getJobById(id: string): Promise<JobRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(jobs).where(eq(jobs.id, id)).limit(1);
      return rows[0] ? mapJob(rows[0]) : null;
    });
  }

  public async getJobBySlug(slug: string): Promise<JobRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(jobs).where(eq(jobs.slug, slug)).limit(1);
      return rows[0] ? mapJob(rows[0]) : null;
    });
  }

  public async createJob(input: typeof jobs.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(jobs).values(input);
    });
  }

  public async updateJob(id: string, patch: Partial<typeof jobs.$inferInsert>): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx.update(jobs).set(patch).where(eq(jobs.id, id)).returning({ id: jobs.id });
      return updated.length > 0;
    });
  }

  public async deleteJob(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx.delete(jobs).where(eq(jobs.id, id)).returning({ id: jobs.id });
      return deleted.length > 0;
    });
  }

  public async countJobs(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(jobs);
      return Number(rows[0]?.count ?? 0);
    });
  }

  /**
   * Windowed indexed scheduler claim using PostgreSQL FOR UPDATE SKIP LOCKED
   * so concurrent scheduler pods never double-fire the same due job.
   */
  public async claimDueJobsWindow(nowIso: string, limit = 500): Promise<
    Array<{
      id: string;
      cron_expression: string;
      timezone: string;
      next_run_at: string;
      misfire_policy: string;
      misfire_grace_sec: number;
      holiday_calendar: string;
      blackout_windows_json: string;
    }>
  > {
    const safeLimit = Math.min(2000, Math.max(1, limit));
    return this.handle.withAppTransaction(async (tx) => {
      const res = await tx.execute(sql`
        SELECT id, cron_expression, timezone, next_run_at,
               misfire_policy, misfire_grace_sec, holiday_calendar, blackout_windows_json
        FROM jobs
        WHERE status = 'ACTIVE'
          AND next_run_at IS NOT NULL
          AND next_run_at <= ${nowIso}::timestamptz
        ORDER BY next_run_at ASC
        LIMIT ${safeLimit}
        FOR UPDATE SKIP LOCKED
      `);

      const rows = ((res as { rows?: Array<Record<string, unknown>> })?.rows ?? []);
      return rows.map((r) => ({
        id: String(r.id),
        cron_expression: String(r.cron_expression),
        timezone: String(r.timezone),
        next_run_at: r.next_run_at instanceof Date ? r.next_run_at.toISOString() : new Date(String(r.next_run_at)).toISOString(),
        misfire_policy: String(r.misfire_policy ?? 'SKIP'),
        misfire_grace_sec: Number(r.misfire_grace_sec ?? 60),
        holiday_calendar: String(r.holiday_calendar ?? 'none'),
        blackout_windows_json: String(r.blackout_windows_json ?? '[]'),
      }));
    });
  }

  // ==================== JOB VERSIONS ====================

  public async listJobVersions(jobId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(jobVersions)
        .where(eq(jobVersions.jobId, jobId))
        .orderBy(desc(jobVersions.version));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async getJobVersion(jobId: string, version: number) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(jobVersions)
        .where(and(eq(jobVersions.jobId, jobId), eq(jobVersions.version, version)))
        .limit(1);
      const r = rows[0];
      return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
    });
  }

  public async insertJobVersion(input: typeof jobVersions.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(jobVersions).values(input).onConflictDoNothing();
    });
  }

  // ==================== JOB RUNS ====================

  public async listRunsPaginated(params: {
    limit: number;
    offset: number;
    jobId?: string;
    status?: string;
    trigger?: string;
    workflowRunId?: string;
    correlationId?: string;
    search?: string;
  }): Promise<{ items: Array<JobRunRow & { jobName?: string; jobSlug?: string; jobRuntime?: string }>; total: number }> {
    return this.handle.withAppTransaction(async (tx) => {
      const conditions = [];
      if (params.jobId) conditions.push(eq(jobRuns.jobId, params.jobId));
      if (params.status) conditions.push(eq(jobRuns.status, params.status));
      if (params.trigger) conditions.push(eq(jobRuns.trigger, params.trigger));
      if (params.workflowRunId) conditions.push(eq(jobRuns.workflowRunId, params.workflowRunId));
      if (params.correlationId) conditions.push(eq(jobRuns.correlationId, params.correlationId));
      if (params.search) {
        const pattern = `%${params.search}%`;
        conditions.push(
          sql`(${jobs.name} ILIKE ${pattern} OR ${jobRuns.id} ILIKE ${pattern} OR COALESCE(${jobRuns.errorMessage}, '') ILIKE ${pattern} OR ${jobRuns.worker} ILIKE ${pattern})`
        );
      }
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [countRows, rows] = await Promise.all([
        tx
          .select({ count: sql<number>`count(*)::int` })
          .from(jobRuns)
          .leftJoin(jobs, eq(jobRuns.jobId, jobs.id))
          .where(whereClause),
        tx
          .select({
            run: jobRuns,
            jobName: jobs.name,
            jobSlug: jobs.slug,
            jobRuntime: jobs.runtime,
          })
          .from(jobRuns)
          .leftJoin(jobs, eq(jobRuns.jobId, jobs.id))
          .where(whereClause)
          .orderBy(desc(jobRuns.startedAt))
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return {
        total: Number(countRows[0]?.count ?? 0),
        items: rows.map((r) => ({
          ...mapRun(r.run),
          jobName: r.jobName ?? undefined,
          jobSlug: r.jobSlug ?? undefined,
          jobRuntime: r.jobRuntime ?? undefined,
        })),
      };
    });
  }

  public async getRunById(id: string): Promise<JobRunRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(jobRuns).where(eq(jobRuns.id, id)).limit(1);
      return rows[0] ? mapRun(rows[0]) : null;
    });
  }

  public async getRunWithJobById(
    id: string
  ): Promise<(JobRunRow & { jobName?: string; jobRuntime?: string }) | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          run: jobRuns,
          jobName: jobs.name,
          jobRuntime: jobs.runtime,
        })
        .from(jobRuns)
        .innerJoin(jobs, eq(jobs.id, jobRuns.jobId))
        .where(eq(jobRuns.id, id))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        ...mapRun(r.run),
        jobName: r.jobName,
        jobRuntime: r.jobRuntime,
      };
    });
  }

  public async countActiveRunsForJob(jobId: string): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(jobRuns)
        .where(and(eq(jobRuns.jobId, jobId), inArray(jobRuns.status, ['QUEUED', 'RUNNING'])));
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async recoverOrphanedRuns(now = new Date()): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(jobRuns)
        .set({
          status: 'FAILED',
          errorMessage: 'Worker restarted before completion',
          finishedAt: now,
        })
        .where(inArray(jobRuns.status, ['QUEUED', 'RUNNING']))
        .returning({ id: jobRuns.id });
      await tx.update(jobs).set({ status: 'ACTIVE' }).where(eq(jobs.status, 'RUNNING'));
      return updated.length;
    });
  }

  public async killActiveRunRecord(runId: string, now = new Date()): Promise<{ jobId: string } | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(jobRuns)
        .set({ status: 'KILLED', errorMessage: 'Terminated by operator', finishedAt: now })
        .where(and(eq(jobRuns.id, runId), inArray(jobRuns.status, ['QUEUED', 'RUNNING'])))
        .returning({ jobId: jobRuns.jobId });
      return updated[0] ?? null;
    });
  }

  public async findLatestRunIdByCorrelation(correlationId: string): Promise<string | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ id: jobRuns.id })
        .from(jobRuns)
        .where(eq(jobRuns.correlationId, correlationId))
        .orderBy(desc(jobRuns.startedAt))
        .limit(1);
      return rows[0]?.id ?? null;
    });
  }

  public async createRun(input: typeof jobRuns.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(jobRuns).values(input);
    });
  }

  public async updateRun(id: string, patch: Partial<typeof jobRuns.$inferInsert>): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(jobRuns).set(patch).where(eq(jobRuns.id, id));
    });
  }

  public async listRunsByWorkflowAndJobIds(workflowRunId: string, jobIds: string[]): Promise<JobRunRow[]> {
    if (jobIds.length === 0) return [];
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(jobRuns)
        .where(and(eq(jobRuns.workflowRunId, workflowRunId), inArray(jobRuns.jobId, jobIds)))
        .orderBy(desc(jobRuns.startedAt));
      return rows.map(mapRun);
    });
  }

  public async getAverageDurationMs(jobId: string): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ avg: sql<number>`COALESCE(AVG(${jobRuns.durationMs}), 0)::float` })
        .from(jobRuns)
        .where(and(eq(jobRuns.jobId, jobId), sql`${jobRuns.durationMs} IS NOT NULL`));
      return Math.round(Number(rows[0]?.avg ?? 0));
    });
  }

  public async getDashboardSummary() {
    return this.handle.withAppTransaction(async (tx) => {
      const since24h = new Date(Date.now() - 24 * 3600_000);
      const [jobRows, run24hRows, runningNowRows, dlqRows, recentRuns, upcomingJobs, liveRuns] = await Promise.all([
        tx
          .select({ status: jobs.status, count: sql<number>`count(*)::int` })
          .from(jobs)
          .groupBy(jobs.status),
        tx
          .select({
            status: jobRuns.status,
            count: sql<number>`count(*)::int`,
            avgMs: sql<number>`COALESCE(AVG(${jobRuns.durationMs}), 0)::float`,
          })
          .from(jobRuns)
          .where(gte(jobRuns.startedAt, since24h))
          .groupBy(jobRuns.status),
        tx
          .select({ count: sql<number>`count(*)::int` })
          .from(jobRuns)
          .where(eq(jobRuns.status, 'RUNNING')),
        tx.select({ count: sql<number>`count(*)::int` }).from(jobDlq).where(eq(jobDlq.replayed, 0)),
        tx
          .select({ run: jobRuns, jobName: jobs.name, jobRuntime: jobs.runtime })
          .from(jobRuns)
          .innerJoin(jobs, eq(jobRuns.jobId, jobs.id))
          .orderBy(desc(jobRuns.startedAt))
          .limit(12),
        tx
          .select()
          .from(jobs)
          .where(and(sql`${jobs.status} != 'PAUSED'`, sql`${jobs.nextRunAt} IS NOT NULL`))
          .orderBy(asc(jobs.nextRunAt))
          .limit(8),
        tx
          .select({ run: jobRuns, jobName: jobs.name, jobRuntime: jobs.runtime })
          .from(jobRuns)
          .innerJoin(jobs, eq(jobRuns.jobId, jobs.id))
          .where(inArray(jobRuns.status, ['RUNNING', 'QUEUED']))
          .orderBy(desc(jobRuns.startedAt)),
      ]);

      return {
        jobRows,
        run24hRows,
        runningNow: Number(runningNowRows[0]?.count ?? 0),
        dlqOpen: Number(dlqRows[0]?.count ?? 0),
        recentRuns: recentRuns.map((r) => ({
          ...mapRun(r.run),
          jobName: r.jobName,
          jobRuntime: r.jobRuntime,
        })),
        upcomingJobs: upcomingJobs.map(mapJob),
        liveRuns: liveRuns.map((r) => ({
          ...mapRun(r.run),
          jobName: r.jobName,
          jobRuntime: r.jobRuntime,
        })),
      };
    });
  }

  // ==================== JOB RUN LOGS ====================

  public async getMaxLogId(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ maxId: sql<number>`COALESCE(MAX(${jobRunLogs.id}), 0)::int` }).from(jobRunLogs);
      return Number(rows[0]?.maxId ?? 0);
    });
  }

  public async insertSingleLogLine(entry: { runId: string; ts: string; stream: string; line: string }): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const inserted = await tx
        .insert(jobRunLogs)
        .values({
          runId: entry.runId,
          ts: new Date(entry.ts),
          stream: entry.stream,
          line: entry.line,
        })
        .returning({ id: jobRunLogs.id });
      return Number(inserted[0]?.id ?? 0);
    });
  }

  public async batchInsertLogLines(
    entries: Array<{ runId: string; ts: string; stream: string; line: string }>
  ): Promise<number> {
    if (entries.length === 0) return 0;
    return this.handle.withAppTransaction(async (tx) => {
      await tx.insert(jobRunLogs).values(
        entries.map((e) => ({
          runId: e.runId,
          ts: new Date(e.ts),
          stream: e.stream,
          line: e.line,
        }))
      );
      return entries.length;
    });
  }

  public async listRunLogs(runId: string, afterId = 0, limit = 5000) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(jobRunLogs)
        .where(afterId > 0 ? and(eq(jobRunLogs.runId, runId), sql`${jobRunLogs.id} > ${afterId}`) : eq(jobRunLogs.runId, runId))
        .orderBy(asc(jobRunLogs.id))
        .limit(limit);
      return rows.map((r) => ({
        id: Number(r.id),
        runId: r.runId,
        ts: r.ts.toISOString(),
        stream: r.stream as 'stdout' | 'stderr' | 'system',
        line: r.line,
      }));
    });
  }

  public async listRecentRunLogsTail(runId: string, limit = 40) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ ts: jobRunLogs.ts, stream: jobRunLogs.stream, line: jobRunLogs.line })
        .from(jobRunLogs)
        .where(eq(jobRunLogs.runId, runId))
        .orderBy(desc(jobRunLogs.id))
        .limit(limit);
      return rows.reverse().map((r) => ({
        ts: r.ts.toISOString(),
        stream: r.stream,
        line: r.line,
      }));
    });
  }

  public async deleteRunLogsBeforeId(runId: string, cutoffId: number): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.delete(jobRunLogs).where(and(eq(jobRunLogs.runId, runId), lt(jobRunLogs.id, cutoffId)));
    });
  }

  // ==================== DEAD-LETTER QUEUE ====================

  public async listDlq(includeReplayed = true) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ dlq: jobDlq, jobName: jobs.name })
        .from(jobDlq)
        .innerJoin(jobs, eq(jobDlq.jobId, jobs.id))
        .where(includeReplayed ? undefined : eq(jobDlq.replayed, 0))
        .orderBy(asc(jobDlq.replayed), desc(jobDlq.createdAt))
        .limit(200);
      return rows.map((r) => ({
        ...r.dlq,
        jobName: r.jobName,
        createdAt: r.dlq.createdAt.toISOString(),
      }));
    });
  }

  public async getDlqById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(jobDlq).where(eq(jobDlq.id, id)).limit(1);
      const r = rows[0];
      return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
    });
  }

  public async insertDlq(input: typeof jobDlq.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(jobDlq).values(input);
    });
  }

  public async markDlqReplayed(id: string, replayedRunId: string): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(jobDlq).set({ replayed: 1, replayedRunId }).where(eq(jobDlq.id, id));
    });
  }

  // ==================== DISTRIBUTED CONCURRENCY LOCKS ====================

  public async acquireJobLock(jobId: string, runId: string, holderNodeId: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + Math.max(5_000, ttlMs));
    return this.handle.withAppTransaction(async (tx) => {
      const res = await tx.execute(sql`
        INSERT INTO job_concurrency_locks (job_id, run_id, holder_node_id, acquired_at, expires_at)
        VALUES (${jobId}, ${runId}, ${holderNodeId}, ${now.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz)
        ON CONFLICT (job_id) DO UPDATE
          SET run_id = EXCLUDED.run_id,
              holder_node_id = EXCLUDED.holder_node_id,
              acquired_at = EXCLUDED.acquired_at,
              expires_at = EXCLUDED.expires_at
          WHERE job_concurrency_locks.expires_at <= ${now.toISOString()}::timestamptz
        RETURNING job_id
      `);
      const rows = (res as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
      return rows.length > 0;
    });
  }

  public async releaseJobLock(jobId: string, runId?: string): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      if (runId) {
        await tx
          .delete(jobConcurrencyLocks)
          .where(and(eq(jobConcurrencyLocks.jobId, jobId), eq(jobConcurrencyLocks.runId, runId)));
      } else {
        await tx.delete(jobConcurrencyLocks).where(eq(jobConcurrencyLocks.jobId, jobId));
      }
    });
  }

  public async listActiveJobLocks(): Promise<Array<{ jobId: string; runId: string; holderNodeId: string }>> {
    return this.handle.withAppTransaction(async (tx) => {
      const now = new Date();
      await tx.delete(jobConcurrencyLocks).where(lte(jobConcurrencyLocks.expiresAt, now));
      const rows = await tx.select().from(jobConcurrencyLocks);
      return rows.map((r) => ({ jobId: r.jobId, runId: r.runId, holderNodeId: r.holderNodeId }));
    });
  }
}
