import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import type { DatabaseHandle } from '../client.js';
import { runArtifacts, runResults, stateOutboxEvents, stateTransitionRules } from '../schema/index.js';

export const MAX_DB_ARTIFACT_BYTES = 2 * 1024 * 1024; // 2 MB limit for PostgreSQL bytea fallback

function mapResult(r: typeof runResults.$inferSelect) {
  return {
    ...r,
    firstFetchedAt: r.firstFetchedAt ? r.firstFetchedAt.toISOString() : null,
    lastFetchedAt: r.lastFetchedAt ? r.lastFetchedAt.toISOString() : null,
    acknowledgedAt: r.acknowledgedAt ? r.acknowledgedAt.toISOString() : null,
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapArtifact(r: typeof runArtifacts.$inferSelect) {
  return {
    ...r,
    lastDownloadedAt: r.lastDownloadedAt ? r.lastDownloadedAt.toISOString() : null,
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}

function mapOutbox(r: typeof stateOutboxEvents.$inferSelect) {
  return {
    ...r,
    dispatchedAt: r.dispatchedAt ? r.dispatchedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  };
}

function mapRule(r: typeof stateTransitionRules.$inferSelect) {
  return {
    ...r,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export class ResultsRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  // ==================== RUN RESULTS ====================

  public async upsertPendingResult(input: typeof runResults.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(runResults).values(input).onConflictDoNothing();
    });
  }

  public async getResultByRunId(runId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(runResults).where(eq(runResults.runId, runId)).limit(1);
      return rows[0] ? mapResult(rows[0]) : null;
    });
  }

  public async getResultByIdempotencyKey(jobId: string, idempotencyKey: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(runResults)
        .where(and(eq(runResults.jobId, jobId), eq(runResults.idempotencyKey, idempotencyKey)))
        .limit(1);
      return rows[0] ? mapResult(rows[0]) : null;
    });
  }

  public async listResultsByCorrelation(correlationId: string, limit = 100) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(runResults)
        .where(eq(runResults.correlationId, correlationId))
        .orderBy(desc(runResults.createdAt))
        .limit(limit);
      return rows.map(mapResult);
    });
  }

  public async updateResult(runId: string, patch: Partial<typeof runResults.$inferInsert>): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(runResults).set(patch).where(eq(runResults.runId, runId));
    });
  }

  public async incrementFetchCount(runId: string, now = new Date()): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .update(runResults)
        .set({
          fetchedCount: sql`${runResults.fetchedCount} + 1`,
          firstFetchedAt: sql`COALESCE(${runResults.firstFetchedAt}, ${now.toISOString()}::timestamptz)`,
          lastFetchedAt: now,
          updatedAt: now,
        })
        .where(eq(runResults.runId, runId));
    });
  }

  public async expireStaleResults(now = new Date()): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(runResults)
        .set({ resultState: 'EXPIRED', updatedAt: now })
        .where(
          and(
            lt(runResults.expiresAt, now),
            sql`${runResults.resultState} NOT IN ('EXPIRED', 'ACKNOWLEDGED')`
          )
        )
        .returning({ runId: runResults.runId });
      return updated.length;
    });
  }

  // ==================== RUN ARTIFACTS (S3 OR <=2MB PG BYTEA) ====================

  public async insertArtifact(input: typeof runArtifacts.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(runArtifacts).values(input);
    });
  }

  public async listArtifactsByRun(runId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: runArtifacts.id,
          runId: runArtifacts.runId,
          jobId: runArtifacts.jobId,
          name: runArtifacts.name,
          mimeType: runArtifacts.mimeType,
          sizeBytes: runArtifacts.sizeBytes,
          sha256: runArtifacts.sha256,
          storageBackend: runArtifacts.storageBackend,
          objectKey: runArtifacts.objectKey,
          downloadCount: runArtifacts.downloadCount,
          lastDownloadedAt: runArtifacts.lastDownloadedAt,
          expiresAt: runArtifacts.expiresAt,
          createdAt: runArtifacts.createdAt,
        })
        .from(runArtifacts)
        .where(eq(runArtifacts.runId, runId))
        .orderBy(desc(runArtifacts.createdAt));

      return rows.map((r) => ({
        ...r,
        lastDownloadedAt: r.lastDownloadedAt ? r.lastDownloadedAt.toISOString() : null,
        expiresAt: r.expiresAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  public async getArtifactById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(runArtifacts).where(eq(runArtifacts.id, id)).limit(1);
      return rows[0] ? mapArtifact(rows[0]) : null;
    });
  }

  public async incrementArtifactDownload(id: string, now = new Date()): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .update(runArtifacts)
        .set({
          downloadCount: sql`${runArtifacts.downloadCount} + 1`,
          lastDownloadedAt: now,
        })
        .where(eq(runArtifacts.id, id));
    });
  }

  // ==================== TRANSACTIONAL OUTBOX ====================

  public async finalizeResultWithOutbox(params: {
    runId: string;
    resultState: string;
    summary: string;
    outputJson: string;
    outputSha256: string;
    now: Date;
    outbox: typeof stateOutboxEvents.$inferInsert;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .update(runResults)
        .set({
          resultState: params.resultState,
          summary: params.summary,
          outputJson: params.outputJson,
          outputSha256: params.outputSha256,
          updatedAt: params.now,
        })
        .where(eq(runResults.runId, params.runId));

      await tx.insert(stateOutboxEvents).values(params.outbox);
    });
  }

  public async acknowledgeResultWithOutbox(params: {
    runId: string;
    acknowledgedAt: Date;
    acknowledgedBy: string;
    ackNote: string | null;
    outbox: typeof stateOutboxEvents.$inferInsert;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .update(runResults)
        .set({
          resultState: 'CONSUMED',
          acknowledgedAt: params.acknowledgedAt,
          acknowledgedBy: params.acknowledgedBy,
          ackNote: params.ackNote,
          updatedAt: params.acknowledgedAt,
        })
        .where(eq(runResults.runId, params.runId));

      await tx.insert(stateOutboxEvents).values(params.outbox);
    });
  }

  public async insertOutboxEvent(input: typeof stateOutboxEvents.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(stateOutboxEvents).values(input);
    });
  }

  public async getOutboxEventById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(stateOutboxEvents).where(eq(stateOutboxEvents.id, id)).limit(1);
      return rows[0] ? mapOutbox(rows[0]) : null;
    });
  }

  public async listOutboxEvents(params?: { status?: string; runId?: string; eventType?: string; limit?: number }) {
    return this.handle.withAppTransaction(async (tx) => {
      const conditions = [];
      if (params?.status) conditions.push(eq(stateOutboxEvents.status, params.status));
      if (params?.runId) conditions.push(eq(stateOutboxEvents.runId, params.runId));
      if (params?.eventType) conditions.push(eq(stateOutboxEvents.eventType, params.eventType));
      const rows = await tx
        .select()
        .from(stateOutboxEvents)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(stateOutboxEvents.createdAt))
        .limit(params?.limit ?? 100);
      return rows.map(mapOutbox);
    });
  }

  public async listPendingOutboxEvents(limit = 50) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(stateOutboxEvents)
        .where(eq(stateOutboxEvents.status, 'PENDING'))
        .orderBy(asc(stateOutboxEvents.createdAt))
        .limit(limit);
      return rows.map(mapOutbox);
    });
  }

  public async updateOutboxEvent(id: string, patch: Partial<typeof stateOutboxEvents.$inferInsert>): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(stateOutboxEvents).set(patch).where(eq(stateOutboxEvents.id, id));
    });
  }

  public async incrementOutboxAndUpdate(
    id: string,
    patch: { status: string; dispatchedSinksJson: string; lastError: string | null; dispatchedAt: Date }
  ): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .update(stateOutboxEvents)
        .set({
          status: patch.status,
          attempts: sql`${stateOutboxEvents.attempts} + 1`,
          dispatchedSinksJson: patch.dispatchedSinksJson,
          lastError: patch.lastError,
          dispatchedAt: patch.dispatchedAt,
        })
        .where(eq(stateOutboxEvents.id, id));
    });
  }

  // ==================== STATE TRANSITION RULES ====================

  public async countEnabledRules(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(stateTransitionRules)
        .where(eq(stateTransitionRules.enabled, 1));
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async listRules() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(stateTransitionRules).orderBy(desc(stateTransitionRules.createdAt));
      return rows.map(mapRule);
    });
  }

  public async getRuleById(id: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(stateTransitionRules).where(eq(stateTransitionRules.id, id)).limit(1);
      return rows[0] ? mapRule(rows[0]) : null;
    });
  }

  public async listEnabledRulesForEvent(eventType: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(stateTransitionRules)
        .where(and(eq(stateTransitionRules.enabled, 1), eq(stateTransitionRules.eventType, eventType)))
        .orderBy(asc(stateTransitionRules.createdAt));
      return rows.map(mapRule);
    });
  }

  public async createRule(input: typeof stateTransitionRules.$inferInsert): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(stateTransitionRules).values(input);
    });
  }

  public async deleteRule(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx
        .delete(stateTransitionRules)
        .where(eq(stateTransitionRules.id, id))
        .returning({ id: stateTransitionRules.id });
      return deleted.length > 0;
    });
  }
}
