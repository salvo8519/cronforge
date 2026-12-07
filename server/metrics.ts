import type { ClusterLeaderCoordinator } from './clusterLeader.js';
import type { ControlPlaneDb } from './db.js';

const METRICS_WINDOW_HOURS = 24;

export function renderPrometheusMetrics(
  store: ControlPlaneDb,
  leader?: ClusterLeaderCoordinator
): string {
  const windowCutoffIso = new Date(Date.now() - METRICS_WINDOW_HOURS * 3600_000).toISOString();

  const jobsByStatus = store.db
    .prepare('SELECT status, COUNT(*) as c FROM jobs GROUP BY status')
    .all() as Array<{ status: string; c: number }>;

  // Indexed 24-hour sliding window eliminates unbounded full-table scans on job_runs
  const runsByStatus24h = store.db
    .prepare(
      `SELECT status, COUNT(*) as c
       FROM job_runs
       WHERE started_at >= ?
       GROUP BY status`
    )
    .all(windowCutoffIso) as Array<{ status: string; c: number }>;

  const dlqOpen = (
    store.db.prepare('SELECT COUNT(*) as c FROM job_dlq WHERE replayed = 0').get() as { c: number }
  ).c;

  const avgDuration24h = (
    store.db
      .prepare(
        `SELECT COALESCE(AVG(duration_ms), 0) as avg_ms
         FROM job_runs
         WHERE started_at >= ? AND duration_ms IS NOT NULL`
      )
      .get(windowCutoffIso) as { avg_ms: number }
  ).avg_ms;

  const webhookRetriesPending = (
    store.db
      .prepare('SELECT COUNT(*) as c FROM webhook_deliveries WHERE success = 0 AND next_retry_at IS NOT NULL')
      .get() as { c: number }
  ).c;

  const onlineAgents = (
    store.db
      .prepare(
        `SELECT COUNT(*) as c FROM remote_agents
         WHERE last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= ?`
      )
      .get(new Date(Date.now() - 45_000).toISOString()) as { c: number }
  ).c;

  const isLeaderVal = leader ? (leader.isLeader() ? 1 : 0) : 1;

  const lines: string[] = [
    '# HELP cronforge_jobs_total Total configured jobs grouped by status',
    '# TYPE cronforge_jobs_total gauge',
  ];
  for (const row of jobsByStatus) {
    lines.push(`cronforge_jobs_total{status="${row.status}"} ${row.c}`);
  }

  lines.push(
    '# HELP cronforge_runs_total Job runs in the last 24 hours grouped by status',
    '# TYPE cronforge_runs_total gauge'
  );
  for (const row of runsByStatus24h) {
    lines.push(`cronforge_runs_total{status="${row.status}",window="24h"} ${row.c}`);
  }

  lines.push(
    '# HELP cronforge_dlq_open_total Number of unreplayed failures in Dead-Letter Queue',
    '# TYPE cronforge_dlq_open_total gauge',
    `cronforge_dlq_open_total ${dlqOpen}`,
    '# HELP cronforge_run_duration_avg_ms Average run duration in milliseconds over the last 24 hours',
    '# TYPE cronforge_run_duration_avg_ms gauge',
    `cronforge_run_duration_avg_ms ${Math.round(avgDuration24h)}`,
    '# HELP cronforge_agents_online_total Number of remote agents with active heartbeat',
    '# TYPE cronforge_agents_online_total gauge',
    `cronforge_agents_online_total ${onlineAgents}`,
    '# HELP cronforge_webhook_retries_pending_total Pending webhook deliveries queued for exponential backoff retry',
    '# TYPE cronforge_webhook_retries_pending_total gauge',
    `cronforge_webhook_retries_pending_total ${webhookRetriesPending}`,
    '# HELP cronforge_cluster_is_leader Whether this Control Plane node currently holds the cluster coordinator lease (1=leader, 0=standby)',
    '# TYPE cronforge_cluster_is_leader gauge',
    `cronforge_cluster_is_leader ${isLeaderVal}`
  );

  return `${lines.join('\n')}\n`;
}
