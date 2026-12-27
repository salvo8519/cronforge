import type { ClusterLeaderCoordinator } from './clusterLeader.js';
import type { ControlPlaneDb } from './db.js';

const METRICS_WINDOW_HOURS = 24;

export async function renderPrometheusMetrics(
  store: ControlPlaneDb,
  leader?: ClusterLeaderCoordinator
): Promise<string> {
  const windowCutoff = new Date(Date.now() - METRICS_WINDOW_HOURS * 3600_000);
  const heartbeatCutoff = new Date(Date.now() - 45_000);
  const snap = await store.repos.operations.getPrometheusSnapshot(windowCutoff, heartbeatCutoff);

  const isLeaderVal = leader ? (leader.isLeader() ? 1 : 0) : 1;

  const lines: string[] = [
    '# HELP cronforge_jobs_total Total configured jobs grouped by status',
    '# TYPE cronforge_jobs_total gauge',
  ];
  for (const row of snap.jobsByStatus) {
    lines.push(`cronforge_jobs_total{status="${row.status}"} ${row.c}`);
  }

  lines.push(
    '# HELP cronforge_runs_total Job runs in the last 24 hours grouped by status',
    '# TYPE cronforge_runs_total gauge'
  );
  for (const row of snap.runsByStatus24h) {
    lines.push(`cronforge_runs_total{status="${row.status}",window="24h"} ${row.c}`);
  }

  lines.push(
    '# HELP cronforge_dlq_open_total Number of unreplayed failures in Dead-Letter Queue',
    '# TYPE cronforge_dlq_open_total gauge',
    `cronforge_dlq_open_total ${snap.dlqOpen}`,
    '# HELP cronforge_run_duration_avg_ms Average run duration in milliseconds over the last 24 hours',
    '# TYPE cronforge_run_duration_avg_ms gauge',
    `cronforge_run_duration_avg_ms ${Math.round(snap.avgDuration24h)}`,
    '# HELP cronforge_agents_online_total Number of remote agents with active heartbeat',
    '# TYPE cronforge_agents_online_total gauge',
    `cronforge_agents_online_total ${snap.onlineAgents}`,
    '# HELP cronforge_webhook_retries_pending_total Pending webhook deliveries queued for exponential backoff retry',
    '# TYPE cronforge_webhook_retries_pending_total gauge',
    `cronforge_webhook_retries_pending_total ${snap.webhookRetriesPending}`,
    '# HELP cronforge_cluster_is_leader Whether this Control Plane node currently holds the cluster coordinator lease (1=leader, 0=standby)',
    '# TYPE cronforge_cluster_is_leader gauge',
    `cronforge_cluster_is_leader ${isLeaderVal}`
  );

  return `${lines.join('\n')}\n`;
}
