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

function toDependencyRecord(row: {
  id: string;
  parentJobId: string;
  childJobId: string;
  condition: string;
  joinMode: string;
  createdAt: string;
}): JobDependencyRecord {
  return {
    id: row.id,
    parentJobId: row.parentJobId,
    childJobId: row.childJobId,
    condition: (row.condition === 'ON_FAILURE' || row.condition === 'ALWAYS'
      ? row.condition
      : 'ON_SUCCESS') as DagCondition,
    joinMode: (row.joinMode === 'ANY_PARENT' ? 'ANY_PARENT' : 'ALL_PARENTS') as DagJoinMode,
    createdAt: row.createdAt,
  };
}

export class DagService {
  constructor(private readonly store: ControlPlaneDb) {}

  public async listDependencies(): Promise<JobDependencyRecord[]> {
    const rows = await this.store.repos.dagXcom.listAllDependencies();
    return rows.map(toDependencyRecord);
  }

  public async addDependency(params: {
    parentJobId: string;
    childJobId: string;
    condition?: DagCondition;
    joinMode?: DagJoinMode;
    actor?: { id: string; email: string; ip?: string };
  }): Promise<JobDependencyRecord> {
    const parentId = params.parentJobId.trim();
    const childId = params.childJobId.trim();
    if (!parentId || !childId) {
      throw new Error('Both parentJobId and childJobId are required');
    }
    if (parentId === childId) {
      throw new Error('A job cannot depend on itself');
    }

    const [parentExists, childExists] = await Promise.all([
      this.store.repos.jobs.getJobById(parentId),
      this.store.repos.jobs.getJobById(childId),
    ]);
    if (!parentExists || !childExists) {
      throw new Error('Parent or child job not found');
    }

    const condition: DagCondition =
      params.condition === 'ON_FAILURE' || params.condition === 'ALWAYS' ? params.condition : 'ON_SUCCESS';
    const joinMode: DagJoinMode = params.joinMode === 'ANY_PARENT' ? 'ANY_PARENT' : 'ALL_PARENTS';

    if (await this.wouldCreateCycle(parentId, childId)) {
      throw new Error('Dependency rejected: adding this edge would create a cycle in the workflow DAG');
    }

    const id = `dep_${crypto.randomBytes(6).toString('hex')}`;
    const saved = await this.store.repos.dagXcom.upsertDependency({
      id,
      parentJobId: parentId,
      childJobId: childId,
      condition,
      joinMode,
      createdAt: new Date(),
    });

    const record = toDependencyRecord(saved);
    if (params.actor) {
      await this.store.appendAudit({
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

  public async removeDependency(id: string, actor?: { id: string; email: string; ip?: string }): Promise<boolean> {
    const deleted = await this.store.repos.dagXcom.deleteDependency(id);
    if (deleted && actor) {
      await this.store.appendAudit({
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
  public async wouldCreateCycle(parentJobId: string, childJobId: string): Promise<boolean> {
    const edges = await this.listDependencies();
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
  public async resolveReadyChildren(
    completedParentJobId: string,
    parentStatus: RunStatus,
    workflowRunId: string
  ): Promise<Array<{ childJobId: string; matchedEdgeId: string }>> {
    const outgoingRows = await this.store.repos.dagXcom.listChildrenOf(completedParentJobId);
    if (outgoingRows.length === 0) return [];

    const ready: Array<{ childJobId: string; matchedEdgeId: string }> = [];

    for (const edgeRow of outgoingRows) {
      const edge = toDependencyRecord(edgeRow);
      if (!conditionMatches(edge.condition, parentStatus)) {
        continue;
      }

      const childJob = await this.store.repos.jobs.getJobById(edge.childJobId);
      if (!childJob || childJob.status === 'PAUSED') {
        continue;
      }

      const existingChildRuns = await this.store.repos.jobs.listRunsByWorkflowAndJobIds(workflowRunId, [
        edge.childJobId,
      ]);
      if (existingChildRuns.length > 0) {
        continue;
      }

      if (edge.joinMode === 'ANY_PARENT') {
        ready.push({ childJobId: edge.childJobId, matchedEdgeId: edge.id });
        continue;
      }

      // ALL_PARENTS join: verify every incoming parent edge has a terminal run in this workflowRunId matching its condition
      const allIncomingRows = await this.store.repos.dagXcom.listParentsOf(edge.childJobId);
      const otherParentIds = allIncomingRows
        .map((r) => r.parentJobId)
        .filter((pid) => pid !== completedParentJobId);
      const otherRuns =
        otherParentIds.length > 0
          ? await this.store.repos.jobs.listRunsByWorkflowAndJobIds(workflowRunId, otherParentIds)
          : [];

      const latestByJob = new Map<string, RunStatus>();
      for (const run of otherRuns) {
        if (!latestByJob.has(run.jobId)) {
          latestByJob.set(run.jobId, run.status as RunStatus);
        }
      }

      let allSatisfied = true;
      for (const incRow of allIncomingRows) {
        const inc = toDependencyRecord(incRow);
        if (inc.parentJobId === completedParentJobId) {
          if (!conditionMatches(inc.condition, parentStatus)) {
            allSatisfied = false;
            break;
          }
          continue;
        }
        const parentRunStatus = latestByJob.get(inc.parentJobId);
        if (!parentRunStatus || parentRunStatus === 'QUEUED' || parentRunStatus === 'RUNNING') {
          allSatisfied = false;
          break;
        }
        if (!conditionMatches(inc.condition, parentRunStatus)) {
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

  public async getGraphSnapshot(): Promise<DagGraphSnapshot> {
    const [jobs, edges, recentWorkflows] = await Promise.all([
      this.store.repos.jobs.listAllJobs(),
      this.listDependencies(),
      this.store.repos.dagXcom.listRecentWorkflowSummaries(12),
    ]);

    const sortedJobs = [...jobs].sort((a, b) => a.name.localeCompare(b.name));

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

    const nodes: DagGraphNode[] = sortedJobs.map((j) => ({
      id: j.id,
      name: j.name,
      slug: j.slug,
      runtime: j.runtime,
      status: j.status,
      lastRunStatus: j.lastRunStatus,
      cronExpression: j.cronExpression,
      level: computeLevel(j.id),
    }));

    return {
      nodes,
      edges,
      recentWorkflows,
    };
  }
}
