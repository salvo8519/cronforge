import { and, asc, desc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type { DatabaseHandle } from '../client.js';
import { loadMigrationFiles } from '../migrate.js';
import { schemaMigrations } from '../migrationTable.js';
import {
  agentDispatchQueue,
  agentEnrollmentTokens,
  agentReleaseManifests,
  clusterLeases,
  jobDlq,
  jobRunLogs,
  jobRuns,
  jobs,
  remoteAgents,
  sessions,
  systemSettings,
  webhookDeliveries,
  webhooks,
} from '../schema/index.js';

export class OperationsRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  // ==================== SYSTEM SETTINGS ====================

  public async getSetting<T>(key: string, fallback: T): Promise<T> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(systemSettings).where(eq(systemSettings.key, key)).limit(1);
      if (!rows[0]) return fallback;
      try {
        return JSON.parse(rows[0].valueJson) as T;
      } catch {
        return fallback;
      }
    });
  }

  public async setSetting(key: string, value: unknown): Promise<void> {
    const now = new Date();
    const valueJson = JSON.stringify(value);
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .insert(systemSettings)
        .values({ key, valueJson, updatedAt: now })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: { valueJson, updatedAt: now },
        });
    });
  }

  public async listAllSettings(): Promise<Array<{ key: string; valueJson: string; updatedAt: string }>> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(systemSettings).orderBy(asc(systemSettings.key));
      return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
    });
  }

  // ==================== HA CLUSTER LEASES ====================

  public async acquireOrRenewLease(
    leaseName: string,
    holderId: string,
    ttlMs: number
  ): Promise<{ holderId: string; acquiredAt: string; expiresAt: string; isLeader: boolean }> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    return this.handle.withAppTransaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO cluster_leases (lease_name, holder_id, acquired_at, expires_at)
        VALUES (${leaseName}, ${holderId}, ${now.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz)
        ON CONFLICT (lease_name) DO UPDATE
          SET holder_id = EXCLUDED.holder_id,
              acquired_at = CASE
                WHEN cluster_leases.holder_id = EXCLUDED.holder_id THEN cluster_leases.acquired_at
                ELSE EXCLUDED.acquired_at
              END,
              expires_at = EXCLUDED.expires_at
          WHERE cluster_leases.holder_id = EXCLUDED.holder_id
             OR cluster_leases.expires_at <= ${now.toISOString()}::timestamptz
      `);

      const rows = await tx.select().from(clusterLeases).where(eq(clusterLeases.leaseName, leaseName)).limit(1);
      const row = rows[0];
      if (!row) {
        return {
          holderId,
          acquiredAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
          isLeader: false,
        };
      }
      return {
        holderId: row.holderId,
        acquiredAt: row.acquiredAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        isLeader: row.holderId === holderId && row.expiresAt.getTime() > now.getTime(),
      };
    });
  }

  public async releaseLease(leaseName: string, holderId: string): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .delete(clusterLeases)
        .where(and(eq(clusterLeases.leaseName, leaseName), eq(clusterLeases.holderId, holderId)));
    });
  }

  // ==================== DISTRIBUTED RATE LIMIT BUCKETS ====================

  public async consumeRateLimit(
    bucketKey: string,
    limit: number,
    windowMs: number
  ): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
    const nowMs = Date.now();
    const nextResetMs = nowMs + windowMs;
    return this.handle.withAppTransaction(async (tx) => {
      const res = await tx.execute(sql`
        INSERT INTO rate_limit_buckets (bucket_key, count, window_reset_at)
        VALUES (${bucketKey}, 1, ${nextResetMs})
        ON CONFLICT (bucket_key) DO UPDATE SET
          count = CASE
            WHEN rate_limit_buckets.window_reset_at <= ${nowMs} THEN 1
            ELSE rate_limit_buckets.count + 1
          END,
          window_reset_at = CASE
            WHEN rate_limit_buckets.window_reset_at <= ${nowMs} THEN ${nextResetMs}
            ELSE rate_limit_buckets.window_reset_at
          END
        RETURNING count, window_reset_at
      `);
      const rows = (res as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
      const row = rows[0] ?? { count: 1, window_reset_at: nextResetMs };
      const count = Number(row.count ?? 1);
      const resetAt = Number(row.window_reset_at ?? nextResetMs);
      return {
        allowed: count <= limit,
        remaining: Math.max(0, limit - count),
        resetAt,
      };
    });
  }

  // ==================== WEBHOOKS & DELIVERIES ====================

  public async listWebhooks() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(webhooks).orderBy(desc(webhooks.createdAt));
      return rows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));
    });
  }

  public async listEnabledWebhooks() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(webhooks).where(eq(webhooks.enabled, 1));
      return rows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));
    });
  }

  public async getWebhookById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
      const r = rows[0];
      return r
        ? { ...r, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() }
        : null;
    });
  }

  public async createWebhook(input: typeof webhooks.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(webhooks).values(input);
    });
  }

  public async deleteWebhook(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx.delete(webhooks).where(eq(webhooks.id, id)).returning({ id: webhooks.id });
      return deleted.length > 0;
    });
  }

  public async listWebhookDeliveries(webhookId?: string, limit = 50) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(webhookDeliveries)
        .where(webhookId ? eq(webhookDeliveries.webhookId, webhookId) : undefined)
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(limit);
      return rows.map((r) => ({
        ...r,
        nextRetryAt: r.nextRetryAt ? r.nextRetryAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  public async insertWebhookDelivery(input: typeof webhookDeliveries.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(webhookDeliveries).values(input);
    });
  }

  public async listDueWebhookRetries(now = new Date(), limit = 25) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: webhookDeliveries.id,
          webhookId: webhookDeliveries.webhookId,
          event: webhookDeliveries.event,
          payloadJson: webhookDeliveries.payloadJson,
          attemptCount: webhookDeliveries.attemptCount,
          maxAttempts: webhookDeliveries.maxAttempts,
          url: webhooks.url,
          secretCiphertext: webhooks.secretCiphertext,
        })
        .from(webhookDeliveries)
        .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
        .where(
          and(
            eq(webhookDeliveries.success, 0),
            eq(webhooks.enabled, 1),
            sql`${webhookDeliveries.nextRetryAt} IS NOT NULL`,
            lte(webhookDeliveries.nextRetryAt, now),
            sql`${webhookDeliveries.attemptCount} < ${webhookDeliveries.maxAttempts}`
          )
        )
        .orderBy(asc(webhookDeliveries.nextRetryAt))
        .limit(limit);
      return rows;
    });
  }

  public async updateWebhookDelivery(
    id: string,
    patch: Partial<typeof webhookDeliveries.$inferInsert>
  ): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(webhookDeliveries).set(patch).where(eq(webhookDeliveries.id, id));
    });
  }

  // ==================== REMOTE AGENTS, TOKENS, DISPATCH & FLEET RELEASES ====================

  public async listRemoteAgents() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(remoteAgents).orderBy(desc(remoteAgents.createdAt));
      return rows.map((r) => ({
        ...r,
        lastHeartbeatAt: r.lastHeartbeatAt ? r.lastHeartbeatAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  public async getRemoteAgentById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(remoteAgents).where(eq(remoteAgents.id, id)).limit(1);
      const r = rows[0];
      return r
        ? {
            ...r,
            lastHeartbeatAt: r.lastHeartbeatAt ? r.lastHeartbeatAt.toISOString() : null,
            createdAt: r.createdAt.toISOString(),
          }
        : null;
    });
  }

  public async getRemoteAgentByTokenHash(tokenHash: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(remoteAgents).where(eq(remoteAgents.tokenHash, tokenHash)).limit(1);
      const r = rows[0];
      return r
        ? {
            ...r,
            lastHeartbeatAt: r.lastHeartbeatAt ? r.lastHeartbeatAt.toISOString() : null,
            createdAt: r.createdAt.toISOString(),
          }
        : null;
    });
  }

  public async createRemoteAgent(input: typeof remoteAgents.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(remoteAgents).values(input);
    });
  }

  public async updateRemoteAgent(id: string, patch: Partial<typeof remoteAgents.$inferInsert>): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(remoteAgents)
        .set(patch)
        .where(eq(remoteAgents.id, id))
        .returning({ id: remoteAgents.id });
      return updated.length > 0;
    });
  }

  public async deleteRemoteAgent(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx
        .delete(remoteAgents)
        .where(eq(remoteAgents.id, id))
        .returning({ id: remoteAgents.id });
      return deleted.length > 0;
    });
  }

  public async listEnrollmentTokens() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(agentEnrollmentTokens).orderBy(desc(agentEnrollmentTokens.createdAt));
      return rows.map((r) => ({
        ...r,
        expiresAt: r.expiresAt.toISOString(),
        usedAt: r.usedAt ? r.usedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  public async getEnrollmentTokenByHash(tokenHash: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(agentEnrollmentTokens)
        .where(eq(agentEnrollmentTokens.tokenHash, tokenHash))
        .limit(1);
      const r = rows[0];
      return r
        ? {
            ...r,
            expiresAt: r.expiresAt.toISOString(),
            usedAt: r.usedAt ? r.usedAt.toISOString() : null,
            createdAt: r.createdAt.toISOString(),
          }
        : null;
    });
  }

  public async createEnrollmentToken(input: typeof agentEnrollmentTokens.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(agentEnrollmentTokens).values(input);
    });
  }

  public async consumeEnrollmentToken(id: string, usedAt = new Date()): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(agentEnrollmentTokens)
        .set({ usedAt })
        .where(and(eq(agentEnrollmentTokens.id, id), sql`${agentEnrollmentTokens.usedAt} IS NULL`))
        .returning({ id: agentEnrollmentTokens.id });
      return updated.length > 0;
    });
  }

  public async hasSetting(key: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ key: systemSettings.key }).from(systemSettings).where(eq(systemSettings.key, key)).limit(1);
      return rows.length > 0;
    });
  }

  public async enqueueAgentDispatch(input: typeof agentDispatchQueue.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(agentDispatchQueue).values(input);
    });
  }

  public async findPendingDispatchForTags(tags: string[]): Promise<{
    runId: string;
    targetTag: string;
    payloadCiphertext: string;
  } | null> {
    const cleanTags = Array.from(new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean)));
    if (cleanTags.length === 0) return null;

    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          runId: agentDispatchQueue.runId,
          targetTag: agentDispatchQueue.targetTag,
          payloadCiphertext: agentDispatchQueue.payloadCiphertext,
        })
        .from(agentDispatchQueue)
        .where(
          cleanTags.includes('*')
            ? eq(agentDispatchQueue.status, 'PENDING')
            : and(
                eq(agentDispatchQueue.status, 'PENDING'),
                sql`LOWER(${agentDispatchQueue.targetTag}) IN (${sql.join(
                  cleanTags.map((t) => sql`${t}`),
                  sql`, `
                )})`
              )
        )
        .orderBy(asc(agentDispatchQueue.createdAt))
        .limit(1);
      return rows[0] ?? null;
    });
  }

  public async claimDispatchByRunId(runId: string, agentId: string, claimedAt = new Date()): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(agentDispatchQueue)
        .set({ status: 'CLAIMED', agentId, claimedAt })
        .where(and(eq(agentDispatchQueue.runId, runId), eq(agentDispatchQueue.status, 'PENDING')))
        .returning({ runId: agentDispatchQueue.runId });
      return updated.length > 0;
    });
  }

  public async listActiveClaimedDispatchesForWatchdog() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          runId: agentDispatchQueue.runId,
          agentId: agentDispatchQueue.agentId,
          claimedAt: agentDispatchQueue.claimedAt,
          jobId: jobRuns.jobId,
          timeoutSeconds: jobs.timeoutSeconds,
          agentName: remoteAgents.name,
          lastHeartbeatAt: remoteAgents.lastHeartbeatAt,
        })
        .from(agentDispatchQueue)
        .innerJoin(jobRuns, eq(jobRuns.id, agentDispatchQueue.runId))
        .innerJoin(jobs, eq(jobs.id, jobRuns.jobId))
        .leftJoin(remoteAgents, eq(remoteAgents.id, agentDispatchQueue.agentId))
        .where(and(eq(agentDispatchQueue.status, 'CLAIMED'), eq(jobRuns.status, 'RUNNING')));

      return rows.map((r) => ({
        runId: r.runId,
        agentId: r.agentId,
        claimedAt: r.claimedAt ? r.claimedAt.toISOString() : null,
        jobId: r.jobId,
        timeoutSeconds: r.timeoutSeconds,
        agentName: r.agentName,
        lastHeartbeatAt: r.lastHeartbeatAt ? r.lastHeartbeatAt.toISOString() : null,
      }));
    });
  }

  public async updateAgentDispatchStatus(runId: string, status: string): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(agentDispatchQueue).set({ status }).where(eq(agentDispatchQueue.runId, runId));
    });
  }

  public async listStaleClaimedDispatches(cutoff: Date) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(agentDispatchQueue)
        .where(and(eq(agentDispatchQueue.status, 'CLAIMED'), lt(agentDispatchQueue.claimedAt, cutoff)));
      return rows.map((r) => ({
        ...r,
        claimedAt: r.claimedAt ? r.claimedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  public async countActiveDispatchesForAgent(agentId: string): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(agentDispatchQueue)
        .where(and(eq(agentDispatchQueue.agentId, agentId), eq(agentDispatchQueue.status, 'CLAIMED')));
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async listReleaseManifests() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(agentReleaseManifests).orderBy(desc(agentReleaseManifests.createdAt));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async getReleaseManifestById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(agentReleaseManifests)
        .where(eq(agentReleaseManifests.id, id))
        .limit(1);
      const r = rows[0];
      return r ? { ...r, createdAt: r.createdAt.toISOString() } : null;
    });
  }

  public async createReleaseManifest(input: typeof agentReleaseManifests.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(agentReleaseManifests).values(input);
    });
  }

  // ==================== RETENTION PRUNING ====================

  public async pruneExpiredData(cutoffs: {
    now: Date;
    logsCutoff: Date;
    runsCutoff: Date;
    whCutoff: Date;
    enrollCutoff: Date;
  }) {
    return this.handle.withAppTransaction(async (tx) => {
      const delSessions = await tx
        .delete(sessions)
        .where(lt(sessions.expiresAt, cutoffs.now))
        .returning({ k: sessions.tokenHash });

      const delLogs = await tx
        .delete(jobRunLogs)
        .where(lt(jobRunLogs.ts, cutoffs.logsCutoff))
        .returning({ id: jobRunLogs.id });

      const delRunsRes = await tx.execute(sql`
        DELETE FROM job_runs
        WHERE status NOT IN ('QUEUED', 'RUNNING')
          AND started_at < ${cutoffs.runsCutoff.toISOString()}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM job_dlq d WHERE d.run_id = job_runs.id AND d.replayed = 0)
        RETURNING id
      `);

      const delWhRes = await tx.execute(sql`
        DELETE FROM webhook_deliveries
        WHERE created_at < ${cutoffs.whCutoff.toISOString()}::timestamptz
          AND (success = 1 OR next_retry_at IS NULL)
        RETURNING id
      `);

      const delEnrollRes = await tx.execute(sql`
        DELETE FROM agent_enrollment_tokens
        WHERE (used_at IS NOT NULL AND used_at < ${cutoffs.enrollCutoff.toISOString()}::timestamptz)
           OR expires_at < ${cutoffs.enrollCutoff.toISOString()}::timestamptz
        RETURNING id
      `);

      const countRows = (r: unknown): number => ((r as { rows?: unknown[] })?.rows ?? []).length;
      return {
        prunedSessions: delSessions.length,
        prunedRunLogs: delLogs.length,
        prunedJobRuns: countRows(delRunsRes),
        prunedWebhookDeliveries: countRows(delWhRes),
        prunedEnrollmentTokens: countRows(delEnrollRes),
      };
    });
  }

  // ==================== PROMETHEUS METRICS SNAPSHOT ====================

  public async getPrometheusSnapshot(windowCutoff: Date, heartbeatCutoff: Date) {
    return this.handle.withAppTransaction(async (tx) => {
      const [jobsByStatus, runsByStatus24h, dlqOpenRows, avgDurRows, whRetriesRows, onlineAgentsRows] =
        await Promise.all([
          tx
            .select({ status: jobs.status, c: sql<number>`count(*)::int` })
            .from(jobs)
            .groupBy(jobs.status),
          tx
            .select({ status: jobRuns.status, c: sql<number>`count(*)::int` })
            .from(jobRuns)
            .where(gte(jobRuns.startedAt, windowCutoff))
            .groupBy(jobRuns.status),
          tx.select({ c: sql<number>`count(*)::int` }).from(jobDlq).where(eq(jobDlq.replayed, 0)),
          tx
            .select({ avgMs: sql<number>`COALESCE(AVG(${jobRuns.durationMs}), 0)::float` })
            .from(jobRuns)
            .where(and(gte(jobRuns.startedAt, windowCutoff), sql`${jobRuns.durationMs} IS NOT NULL`)),
          tx
            .select({ c: sql<number>`count(*)::int` })
            .from(webhookDeliveries)
            .where(and(eq(webhookDeliveries.success, 0), sql`${webhookDeliveries.nextRetryAt} IS NOT NULL`)),
          tx
            .select({ c: sql<number>`count(*)::int` })
            .from(remoteAgents)
            .where(
              and(sql`${remoteAgents.lastHeartbeatAt} IS NOT NULL`, gte(remoteAgents.lastHeartbeatAt, heartbeatCutoff))
            ),
        ]);

      return {
        jobsByStatus,
        runsByStatus24h,
        dlqOpen: Number(dlqOpenRows[0]?.c ?? 0),
        avgDuration24h: Number(avgDurRows[0]?.avgMs ?? 0),
        webhookRetriesPending: Number(whRetriesRows[0]?.c ?? 0),
        onlineAgents: Number(onlineAgentsRows[0]?.c ?? 0),
      };
    });
  }

  // ==================== MIGRATION STATUS & INTEGRITY ====================

  public async getMigrationStatus() {
    const files = loadMigrationFiles();
    const byVer = new Map(files.map((f) => [f.version, f]));

    const rows = await this.handle.withAppTransaction(async (tx) => {
      return tx.select().from(schemaMigrations).orderBy(asc(schemaMigrations.version));
    });

    const appliedSet = new Set<number>();
    let integrityOk = true;
    const applied = rows.map((r) => {
      appliedSet.add(r.version);
      const file = byVer.get(r.version);
      const checksumValid = file ? file.checksumSha256 === r.checksumSha256 : false;
      if (!checksumValid) integrityOk = false;
      return {
        version: r.version,
        name: r.name,
        checksumSha256: r.checksumSha256,
        dialect: 'postgres' as const,
        executionMs: r.executionMs,
        appliedAt: r.appliedAt.toISOString(),
        reversible: false,
        checksumValid,
      };
    });

    const pending = files
      .filter((f) => !appliedSet.has(f.version))
      .map((f) => ({
        version: f.version,
        name: f.name,
        checksumSha256: f.checksumSha256,
        reversible: false,
      }));

    return {
      activeDialect: 'postgres' as const,
      currentVersion: applied.length > 0 ? applied[applied.length - 1].version : 0,
      latestVersion: files.length > 0 ? files[files.length - 1].version : 0,
      pendingCount: pending.length,
      integrityOk,
      applied,
      pending,
    };
  }
}
