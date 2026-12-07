import { useCallback, useEffect, useState } from 'react';
import { Play, RefreshCw, Terminal } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { JobItem, RunItem } from '../types';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard, StatCard } from '../components/ui/PageHeader';
import { formatDateTime, formatDuration, StatusLabel } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface DashboardSummary {
  kpis: {
    activeJobs: number;
    totalJobs: number;
    successRate24h: number;
    totalRuns24h: number;
    runningNow: number;
    openFailures: number;
  };
  schedulerEnabled: boolean;
  recentRuns: RunItem[];
  upcomingJobs: JobItem[];
  liveRuns: RunItem[];
}

interface DashboardPageProps {
  canRun: boolean;
  onOpenLogs: (runId: string) => void;
  refreshTick: number;
}

function formatCountdown(iso: string | null, nowMs: number): string {
  if (!iso) return '—';
  const diffSec = Math.max(0, Math.floor((new Date(iso).getTime() - nowMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ${diffSec % 60}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

export function DashboardPage({ canRun, onOpenLogs, refreshTick }: DashboardPageProps) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(Date.now());

  const fetchSummary = useCallback(async () => {
    try {
      const res = await apiRequest<DashboardSummary>('/api/v1/dashboard/summary');
      setData(res);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary, refreshTick]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const handleQuickRun = async (job: JobItem) => {
    try {
      const run = await apiRequest<RunItem>(`/api/v1/jobs/${job.id}/run`, { method: 'POST', body: {} });
      pushToast('success', `${job.name} → ${run.id}`);
      onOpenLogs(run.id);
      void fetchSummary();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Run trigger failed');
    }
  };

  const recentColumns: DataTableColumn<RunItem>[] = [
    {
      key: 'job',
      header: 'Job',
      render: (r) => (
        <div className="min-w-0">
          <div className="font-medium text-[var(--text-primary)] truncate">{r.jobName || r.jobId}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">
            {r.id} · v{r.version} · {r.trigger}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t.common.status,
      render: (r) => <StatusLabel status={r.status} />,
    },
    {
      key: 'exit',
      header: 'Exit',
      align: 'right',
      render: (r) => <span className="font-mono tabular-nums">{r.exitCode ?? '—'}</span>,
    },
    {
      key: 'duration',
      header: 'Duration',
      align: 'right',
      render: (r) => <span className="font-mono tabular-nums">{formatDuration(r.durationMs)}</span>,
    },
    {
      key: 'started',
      header: 'Started',
      align: 'right',
      render: (r) => <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">{formatDateTime(r.startedAt, lang)}</span>,
    },
  ];

  const maxDuration = Math.max(
    100,
    ...(data?.recentRuns.map((r) => r.durationMs ?? 0) ?? [100])
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.dashboard.title}
        subtitle={t.dashboard.subtitle}
        actions={
          <button
            type="button"
            onClick={() => void fetchSummary()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t.common.refresh}
          </button>
        }
      />

      {/* 4-column KPI strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label={t.dashboard.activeJobs}
          value={data ? `${data.kpis.activeJobs} / ${data.kpis.totalJobs}` : '—'}
          sublabel={data?.schedulerEnabled ? t.scheduler.engineActive : t.scheduler.enginePaused}
        />
        <StatCard
          label={t.dashboard.successRate}
          value={data ? `${data.kpis.successRate24h}%` : '—'}
          sublabel={data ? `${data.kpis.totalRuns24h} runs (24h)` : undefined}
          tone={data && data.kpis.successRate24h >= 95 ? 'success' : 'default'}
        />
        <StatCard
          label={t.dashboard.runningNow}
          value={data?.kpis.runningNow ?? 0}
          tone={data && data.kpis.runningNow > 0 ? 'accent' : 'default'}
          sublabel="SSE live stream ready"
        />
        <StatCard
          label={t.dashboard.openFailures}
          value={data?.kpis.openFailures ?? 0}
          tone={data && data.kpis.openFailures > 0 ? 'danger' : 'default'}
          sublabel="Dead-Letter Queue"
        />
      </div>

      {/* Live Runs + Upcoming Schedule split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SectionCard title={t.dashboard.liveRuns}>
          {!data || data.liveRuns.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              {t.dashboard.noLiveRuns}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border-divider)]">
              {data.liveRuns.map((run) => (
                <li key={run.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                      {run.jobName || run.jobId}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)]">
                      {run.id} · {run.worker} · started {formatDateTime(run.startedAt, lang)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenLogs(run.id)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    {t.dashboard.openLiveLogs}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title={t.dashboard.upcomingRuns}>
          {!data || data.upcomingJobs.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">{t.common.noData}</div>
          ) : (
            <ul className="divide-y divide-[var(--border-divider)]">
              {data.upcomingJobs.map((job) => (
                <li key={job.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--text-primary)] truncate">{job.name}</div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)]">
                      {job.cronExpression} · {job.runtime} · {formatDateTime(job.nextRunAt, lang)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-xs text-[var(--accent-primary)] tabular-nums">
                      {t.dashboard.nextIn} {formatCountdown(job.nextRunAt, nowMs)}
                    </span>
                    {canRun && (
                      <button
                        type="button"
                        onClick={() => void handleQuickRun(job)}
                        title={t.dashboard.triggerQuickRun}
                        className="p-1.5 rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      {/* Execution duration timeline bar strip + table */}
      <SectionCard
        title={t.dashboard.recentTimeline}
        headerRight={
          data && data.recentRuns.length > 0 ? (
            <div className="flex items-end gap-1 h-7" aria-label="Recent execution latency bars">
              {[...data.recentRuns].reverse().map((r) => {
                const h = Math.max(18, Math.round(((r.durationMs ?? 50) / maxDuration) * 100));
                const color =
                  r.status === 'SUCCESS'
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : r.status === 'RUNNING'
                      ? 'bg-blue-600 dark:bg-blue-400'
                      : 'bg-rose-600 dark:bg-rose-500';
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onOpenLogs(r.id)}
                    title={`${r.jobName || r.jobId} — ${r.status} (${formatDuration(r.durationMs)})`}
                    style={{ height: `${h}%` }}
                    className={`w-2.5 rounded-sm ${color} opacity-85 hover:opacity-100 cursor-pointer transition-opacity`}
                  />
                );
              })}
            </div>
          ) : null
        }
        noPadding
      >
        <DataTable
          columns={recentColumns}
          rows={data?.recentRuns ?? []}
          rowKey={(r) => r.id}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(r) => onOpenLogs(r.id)}
        />
      </SectionCard>
    </div>
  );
}
