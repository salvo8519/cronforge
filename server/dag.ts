import crypto from 'node:crypto';
import type { ControlPlaneDb } from './db.js';
import type { DagCondition, DagJoinMode, JobDependencyRecord, RunStatus } from './types.js';

export interface DagGraphNode {
  id: string;
  name: string;
  slug: string;
  runtime: string;
  status: string;
  lastRunStatus: string | null;
  cronExpression: string;
  level: number;
}

export interface DagGraphSnapshot {
  nodes: DagGraphNode[];
  edges: JobDependencyRecord[];
  recentWorkflows: Array<{
    workflowRunId: string;
    startedAt: string;
    totalRuns: number;
    succeeded: number;
    failed: number;
    running: number;
  }>;
}

function conditionMatches(condition: DagCondition, status: RunStatus): boolean {
  if (condition === 'ALWAYS') return true;
  if (condition === 'ON_SUCCESS') return status === 'SUCCESS';
  if (condition === 'ON_FAILURE') return status === 'FAILED' || status === 'TIMEOUT' || status === 'KILLED';
  return false;
}

export class DagService {
  constructor(private readonly store: ControlPlaneDb) {}

  public listDependencies(): JobDependencyRecord[] {
    const rows = this.store.db
      .prepare('SELECT id, parent_job_id, child_job_id, condition, join_mode, created_at FROM job_dependencies ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapDependencyRow);
  }

  public addDependency(params: {
    parentJobId: string;
    childJobId: string;
    condition?: DagCondition;
    joinMode?: DagJoinMode;
    actor?: { id: string; email: string; ip?: string };
  }): JobDependencyRecord {
    const parentId = params.parentJobId.trim();
    const childId = params.childJobId.trim();
    if (!parentId || !childId) {
      throw new Error('Both parentJobId and childJobId are required');
    }
    if (parentId === childId) {
      throw new Error('A job cannot depend on itself');
    }

    const parentExists = this.store.db.prepare('SELECT id FROM jobs WHERE id = ?').get(parentId);
    const childExists = this.store.db.prepare('SELECT id FROM jobs WHERE id = ?').get(childId);
    if (!parentExists || !childExists) {
      throw new Error('Parent or child job not found');
    }

    const condition: DagCondition =
      params.condition === 'ON_FAILURE' || params.condition === 'ALWAYS' ? params.condition : 'ON_SUCCESS';
    const joinMode: DagJoinMode = params.joinMode === 'ANY_PARENT' ? 'ANY_PARENT' : 'ALL_PARENTS';

    if (this.wouldCreateCycle(parentId, childId)) {
      throw new Error('Dependency rejected: adding this edge would create a cycle in the workflow DAG');
    }

    const id = `dep_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    this.store.db
      .prepare(
        `INSERT INTO job_dependencies (id, parent_job_id, child_job_id, condition, join_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(parent_job_id, child_job_id) DO UPDATE SET
           condition = excluded.condition,
           join_mode = excluded.join_mode`
      )
      .run(id, parentId, childId, condition, joinMode, now);

    const saved = this.store.db
      .prepare('SELECT * FROM job_dependencies WHERE parent_job_id = ? AND child_job_id = ?')
      .get(parentId, childId) as Record<string, unknown>;

    const record = mapDependencyRow(saved);
    if (params.actor) {
      this.store.appendAudit({
        actorId: params.actor.id,
        actorEmail: params.actor.email,
        action: 'DAG_DEPENDENCY_SAVED',
        resourceType: 'dag',
        resourceId: record.id,
        details: { parentJobId: parentId, childJobId: childId, condition, joinMode },
        ipAddress: params.actor.ip,
      });
    }
    return record;
  }

  public removeDependency(id: string, actor?: { id: string; email: string; ip?: string }): boolean {
    const res = this.store.db.prepare('DELETE FROM job_dependencies WHERE id = ?').run(id);
    const deleted = Number(res.changes) > 0;
    if (deleted && actor) {
      this.store.appendAudit({
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'DAG_DEPENDENCY_DELETED',
        resourceType: 'dag',
        resourceId: id,
        ipAddress: actor.ip,
      });
    }
    return deleted;
  }

  /**
   * DFS reachability check: if `parentJobId` is reachable starting from `childJobId`,
   * then adding edge `parentJobId -> childJobId` would create a cycle.
   */
  public wouldCreateCycle(parentJobId: string, childJobId: string): boolean {
    const edges = this.listDependencies();
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      const list = adj.get(e.parentJobId) ?? [];
      list.push(e.childJobId);
      adj.set(e.parentJobId, list);
    }

    const visited = new Set<string>();
    const stack = [childJobId];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (curr === parentJobId) return true;
      if (visited.has(curr)) continue;
      visited.add(curr);
      const next = adj.get(curr) ?? [];
      for (const n of next) {
        if (!visited.has(n)) stack.push(n);
      }
    }
    return false;
  }

  /**
   * Determines which downstream child jobs are ready to be launched (supporting both
   * parallel fan-out and multi-parent ALL_PARENTS / ANY_PARENT fan-in joins) for a given workflowRunId.
   */
  public resolveReadyChildren(
    completedParentJobId: string,
    parentStatus: RunStatus,
    workflowRunId: string
  ): Array<{ childJobId: string; matchedEdgeId: string }> {
    const outgoing = this.store.db
      .prepare('SELECT * FROM job_dependencies WHERE parent_job_id = ?')
      .all(completedParentJobId) as Array<Record<string, unknown>>;

    if (outgoing.length === 0) return [];

    const ready: Array<{ childJobId: string; matchedEdgeId: string }> = [];

    for (const edgeRow of outgoing) {
      const edge = mapDependencyRow(edgeRow);
      if (!conditionMatches(edge.condition, parentStatus)) {
        continue;
      }

      // Skip paused jobs
      const childJob = this.store.db
        .prepare('SELECT id, status FROM jobs WHERE id = ?')
        .get(edge.childJobId) as { id: string; status: string } | undefined;
      if (!childJob || childJob.status === 'PAUSED') {
        continue;
      }

      // Prevent duplicate execution of the same child within the same workflowRunId
      const alreadyRan = this.store.db
        .prepare('SELECT id FROM job_runs WHERE job_id = ? AND workflow_run_id = ? LIMIT 1')
        .get(edge.childJobId, workflowRunId);
      if (alreadyRan) {
        continue;
      }

      if (edge.joinMode === 'ANY_PARENT') {
        ready.push({ childJobId: edge.childJobId, matchedEdgeId: edge.id });
        continue;
      }

      // ALL_PARENTS join: verify every incoming parent edge has a terminal run in this workflowRunId matching its condition
      const allIncoming = this.store.db
        .prepare('SELECT * FROM job_dependencies WHERE child_job_id = ?')
        .all(edge.childJobId) as Array<Record<string, unknown>>;

      let allSatisfied = true;
      for (const incRow of allIncoming) {
        const inc = mapDependencyRow(incRow);
        if (inc.parentJobId === completedParentJobId) {
          if (!conditionMatches(inc.condition, parentStatus)) {
            allSatisfied = false;
            break;
          }
          continue;
        }
        const parentRun = this.store.db
          .prepare(
            `SELECT status FROM job_runs
             WHERE job_id = ? AND workflow_run_id = ?
             ORDER BY started_at DESC LIMIT 1`
          )
          .get(inc.parentJobId, workflowRunId) as { status: RunStatus } | undefined;
        if (!parentRun || parentRun.status === 'QUEUED' || parentRun.status === 'RUNNING') {
          allSatisfied = false;
          break;
        }
        if (!conditionMatches(inc.condition, parentRun.status)) {
          allSatisfied = false;
          break;
        }
      }

      if (allSatisfied) {
        ready.push({ childJobId: edge.childJobId, matchedEdgeId: edge.id });
      }
    }

    return ready;
  }

  public getGraphSnapshot(): DagGraphSnapshot {
    const jobs = this.store.db
      .prepare('SELECT id, name, slug, runtime, status, last_run_status, cron_expression FROM jobs ORDER BY name ASC')
      .all() as Array<{
      id: string;
      name: string;
      slug: string;
      runtime: string;
      status: string;
      last_run_status: string | null;
      cron_expression: string;
    }>;
    const edges = this.listDependencies();

    // Compute topological depth (level) per node for clean left-to-right visual DAG rendering
    const parentsMap = new Map<string, string[]>();
    for (const e of edges) {
      const arr = parentsMap.get(e.childJobId) ?? [];
      arr.push(e.parentJobId);
      parentsMap.set(e.childJobId, arr);
    }

    const levelMemo = new Map<string, number>();
    const computeLevel = (jobId: string, visiting = new Set<string>()): number => {
      if (levelMemo.has(jobId)) return levelMemo.get(jobId)!;
      if (visiting.has(jobId)) return 0;
      visiting.add(jobId);
      const parents = parentsMap.get(jobId) ?? [];
      let lvl = 0;
      for (const p of parents) {
        lvl = Math.max(lvl, computeLevel(p, visiting) + 1);
      }
      visiting.delete(jobId);
      levelMemo.set(jobId, lvl);
      return lvl;
    };

    const nodes: DagGraphNode[] = jobs.map((j) => ({
      id: j.id,
      name: j.name,
      slug: j.slug,
      runtime: j.runtime,
      status: j.status,
      lastRunStatus: j.last_run_status,
      cronExpression: j.cron_expression,
      level: computeLevel(j.id),
    }));

    const wfRows = this.store.db
      .prepare(
        `SELECT workflow_run_id,
                MIN(started_at) as started_at,
                COUNT(*) as total_runs,
                SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) as succeeded,
                SUM(CASE WHEN status IN ('FAILED', 'TIMEOUT', 'KILLED') THEN 1 ELSE 0 END) as failed,
                SUM(CASE WHEN status IN ('QUEUED', 'RUNNING') THEN 1 ELSE 0 END) as running
         FROM job_runs
         WHERE workflow_run_id IS NOT NULL
         GROUP BY workflow_run_id
         ORDER BY started_at DESC
         LIMIT 12`
      )
      .all() as Array<{
      workflow_run_id: string;
      started_at: string;
      total_runs: number;
      succeeded: number;
      failed: number;
      running: number;
    }>;

    return {
      nodes,
      edges,
      recentWorkflows: wfRows.map((w) => ({
        workflowRunId: w.workflow_run_id,
        startedAt: w.started_at,
        totalRuns: Number(w.total_runs),
        succeeded: Number(w.succeeded),
        failed: Number(w.failed),
        running: Number(w.running),
      })),
    };
  }
}

function mapDependencyRow(row: Record<string, unknown>): JobDependencyRecord {
  return {
    id: String(row.id),
    parentJobId: String(row.parent_job_id),
    childJobId: String(row.child_job_id),
    condition: (row.condition === 'ON_FAILURE' || row.condition === 'ALWAYS'
      ? row.condition
      : 'ON_SUCCESS') as DagCondition,
    joinMode: (row.join_mode === 'ANY_PARENT' ? 'ANY_PARENT' : 'ALL_PARENTS') as DagJoinMode,
    createdAt: String(row.created_at),
  };
}
