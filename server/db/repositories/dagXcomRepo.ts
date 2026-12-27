import { asc, eq, sql } from 'drizzle-orm';
import type { DatabaseHandle } from '../client.js';
import { jobDependencies, jobs, workflowXcom } from '../schema/index.js';

export class DagXcomRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  // ==================== DAG DEPENDENCIES ====================

  public async listAllDependencies() {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(jobDependencies).orderBy(asc(jobDependencies.createdAt));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async listParentsOf(childJobId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(jobDependencies)
        .where(eq(jobDependencies.childJobId, childJobId))
        .orderBy(asc(jobDependencies.createdAt));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async listChildrenOf(parentJobId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select()
        .from(jobDependencies)
        .where(eq(jobDependencies.parentJobId, parentJobId))
        .orderBy(asc(jobDependencies.createdAt));
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async upsertDependency(input: {
    id: string;
    parentJobId: string;
    childJobId: string;
    condition: string;
    joinMode: string;
    createdAt: Date;
  }) {
    return this.handle.withAppTransaction(async (tx) => {
      await tx
        .insert(jobDependencies)
        .values(input)
        .onConflictDoUpdate({
          target: [jobDependencies.parentJobId, jobDependencies.childJobId],
          set: {
            condition: input.condition,
            joinMode: input.joinMode,
          },
        });
      const rows = await tx
        .select()
        .from(jobDependencies)
        .where(
          sql`${jobDependencies.parentJobId} = ${input.parentJobId} AND ${jobDependencies.childJobId} = ${input.childJobId}`
        )
        .limit(1);
      const r = rows[0]!;
      return { ...r, createdAt: r.createdAt.toISOString() };
    });
  }

  public async listRecentWorkflowSummaries(limit = 12) {
    return this.handle.withAppTransaction(async (tx) => {
      const res = await tx.execute(sql`
        SELECT workflow_run_id,
               MIN(started_at) AS started_at,
               COUNT(*)::int AS total_runs,
               SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END)::int AS succeeded,
               SUM(CASE WHEN status IN ('FAILED', 'TIMEOUT', 'KILLED') THEN 1 ELSE 0 END)::int AS failed,
               SUM(CASE WHEN status IN ('QUEUED', 'RUNNING') THEN 1 ELSE 0 END)::int AS running
        FROM job_runs
        WHERE workflow_run_id IS NOT NULL
        GROUP BY workflow_run_id
        ORDER BY MIN(started_at) DESC
        LIMIT ${limit}
      `);
      const rows = (res as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
      return rows.map((w) => ({
        workflowRunId: String(w.workflow_run_id),
        startedAt:
          w.started_at instanceof Date ? w.started_at.toISOString() : new Date(String(w.started_at)).toISOString(),
        totalRuns: Number(w.total_runs ?? 0),
        succeeded: Number(w.succeeded ?? 0),
        failed: Number(w.failed ?? 0),
        running: Number(w.running ?? 0),
      }));
    });
  }

  public async deleteDependency(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx
        .delete(jobDependencies)
        .where(eq(jobDependencies.id, id))
        .returning({ id: jobDependencies.id });
      return deleted.length > 0;
    });
  }

  // ==================== WORKFLOW XCOM ====================

  public async upsertXcom(input: {
    id: string;
    workflowRunId: string;
    runId: string;
    jobId: string;
    key: string;
    valueType: string;
    payloadJson: string;
    redacted: number;
    storageBackend?: string;
    objectKey?: string | null;
    createdAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .insert(workflowXcom)
        .values({
          id: input.id,
          workflowRunId: input.workflowRunId,
          runId: input.runId,
          jobId: input.jobId,
          key: input.key,
          valueType: input.valueType,
          payloadJson: input.payloadJson,
          redacted: input.redacted,
          storageBackend: input.storageBackend ?? 'db',
          objectKey: input.objectKey ?? null,
          createdAt: input.createdAt,
        })
        .onConflictDoUpdate({
          target: [workflowXcom.workflowRunId, workflowXcom.jobId, workflowXcom.key],
          set: {
            runId: input.runId,
            valueType: input.valueType,
            payloadJson: input.payloadJson,
            redacted: input.redacted,
            storageBackend: input.storageBackend ?? 'db',
            objectKey: input.objectKey ?? null,
            createdAt: input.createdAt,
          },
        });
    });
  }

  public async listXcomByWorkflow(workflowRunId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: workflowXcom.id,
          workflowRunId: workflowXcom.workflowRunId,
          runId: workflowXcom.runId,
          jobId: workflowXcom.jobId,
          jobName: jobs.name,
          jobSlug: jobs.slug,
          key: workflowXcom.key,
          valueType: workflowXcom.valueType,
          payloadJson: workflowXcom.payloadJson,
          redacted: workflowXcom.redacted,
          storageBackend: workflowXcom.storageBackend,
          objectKey: workflowXcom.objectKey,
          createdAt: workflowXcom.createdAt,
        })
        .from(workflowXcom)
        .leftJoin(jobs, eq(workflowXcom.jobId, jobs.id))
        .where(eq(workflowXcom.workflowRunId, workflowRunId))
        .orderBy(asc(workflowXcom.createdAt));

      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  public async listXcomByRun(runId: string) {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: workflowXcom.id,
          workflowRunId: workflowXcom.workflowRunId,
          runId: workflowXcom.runId,
          jobId: workflowXcom.jobId,
          jobName: jobs.name,
          jobSlug: jobs.slug,
          key: workflowXcom.key,
          valueType: workflowXcom.valueType,
          payloadJson: workflowXcom.payloadJson,
          redacted: workflowXcom.redacted,
          storageBackend: workflowXcom.storageBackend,
          objectKey: workflowXcom.objectKey,
          createdAt: workflowXcom.createdAt,
        })
        .from(workflowXcom)
        .leftJoin(jobs, eq(workflowXcom.jobId, jobs.id))
        .where(eq(workflowXcom.runId, runId))
        .orderBy(asc(workflowXcom.createdAt));

      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }
}
