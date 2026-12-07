import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, Play, RefreshCw, Square, Terminal } from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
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
  canKill: boolean;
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

function formatElapsed(startedAt: string, nowMs: number): string {
  const elapsedSec = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000));
  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export function DashboardPage({ canRun, canKill, onOpenLogs, refreshTick }: DashboardPageProps) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(Date.now());
  const [triggeringJobId, setTriggeringJobId] = useState<string | null>(null);
  const [killingRunId, setKillingRunId] = useState<string | null>(null);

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

  // 1-second clock for countdowns & live elapsed execution timers
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Auto-poll every 2s while at least one run is active so status transitions happen live
  const hasLiveRuns = (data?.liveRuns.length ?? 0) > 0;
  useEffect(() => {
    if (!hasLiveRuns) return;
    const poll = setInterval(() => {
      void fetchSummary();
    }, 2000);
    return () => clearInterval(poll);
  }, [hasLiveRuns, fetchSummary]);

  const activeRunByJobId = useMemo(() => {
    const map = new Map<string, RunItem>();
    for (const r of data?.liveRuns ?? []) {
      map.set(r.jobId, r);
    }
    return map;
  }, [data?.liveRuns]);

  const handleQuickRun = async (job: JobItem) => {
    const existingActive = activeRunByJobId.get(job.id);
    if (existingActive) {
      onOpenLogs(existingActive.id);
      return;
    }
    if (triggeringJobId === job.id) return;
    setTriggeringJobId(job.id);
    try {
      const run = await apiRequest<RunItem>(`/api/v1/jobs/${job.id}/run`, { method: 'POST', body: {} });
      pushToast(
        'success',
        lang === 'it' ? `Avviato: ${job.name} (${run.id})` : `Started: ${job.name} (${run.id})`
      );
      await fetchSummary();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONCURRENCY_CONFLICT') {
        await fetchSummary();
        pushToast(
          'info',
          lang === 'it'
            ? `"${job.name}" è già in esecuzione (blocco sovrapposizione attivo).`
            : `"${job.name}" is already running (overlap lock active).`
        );
      } else {
        pushToast('error', err instanceof Error ? err.message : 'Run trigger failed');
      }
    } finally {
      setTriggeringJobId(null);
    }
  };

  const handleKillRun = async (run: RunItem) => {
    setKillingRunId(run.id);
    try {
      await apiRequest(`/api/v1/runs/${run.id}/kill`, { method: 'POST' });
      pushToast(
        'success',
        lang === 'it'
          ? `Segnale di arresto inviato a ${run.jobName || run.id}`
          : `Stop signal sent to ${run.jobName || run.id}`
      );
      await fetchSummary();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'RUN_NOT_ACTIVE') {
        await fetchSummary();
        pushToast(
          'info',
          lang === 'it' ? 'L’esecuzione si è già conclusa.' : 'Execution has already completed.'
        );
      } else {
        pushToast('error', err instanceof Error ? err.message : 'Stop request failed');
      }
    } finally {
      setKillingRunId(null);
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
      render: (r) => (
        <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
          {formatDateTime(r.startedAt, lang)}
        </span>
      ),
    },
  ];

  const maxDuration = Math.max(
    100,
    ...(data?.recentRuns.map((r) => r.durationMs ?? 0) ?? [100])
  );

  const liveCount = data?.liveRuns.length ?? 0;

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
          sublabel={
            data?.schedulerEnabled
              ? lang === 'it'
                ? 'Scheduler attivo'
                : 'Scheduler active'
              : lang === 'it'
                ? 'Scheduler in pausa'
                : 'Scheduler paused'
          }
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
          sublabel={
            liveCount > 0
              ? lang === 'it'
                ? 'Streaming log SSE attivo'
                : 'Live SSE log stream active'
              : lang === 'it'
                ? 'Pronto per streaming SSE'
                : 'SSE live stream ready'
          }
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
        <SectionCard
          title={t.dashboard.liveRuns}
          headerRight={
            liveCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-[var(--accent-primary)] tabular-nums">
                <span className="w-2 h-2 rounded-full bg-[var(--accent-primary)] animate-pulse" />
                {liveCount}{' '}
                {lang === 'it' ? (liveCount === 1 ? 'attiva' : 'attive') : 'active'}
              </span>
            ) : null
          }
        >
          {!data || data.liveRuns.length === 0 ? (
            <div className="py-6 text-center space-y-1">
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                {t.dashboard.noLiveRuns}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] max-w-sm mx-auto">
                {t.dashboard.noLiveRunsHint}
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border-divider)]">
              {data.liveRuns.map((run) => {
                const elapsedSec = Math.max(
                  1,
                  Math.floor((nowMs - new Date(run.startedAt).getTime()) / 1000)
                );
                // Smooth visual activity progress bar (asymptotic up to 92% while active)
                const progressPct = Math.min(92, Math.max(12, Math.round((elapsedSec / (elapsedSec + 18)) * 100)));
                return (
                  <li key={run.id} className="py-3 first:pt-1 last:pb-1 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-2 h-2 rounded-full bg-[var(--accent-primary)] animate-pulse shrink-0" />
                          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {run.jobName || run.jobId}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono text-[var(--text-muted)] truncate">
                          {run.id} · {run.worker} · {run.trigger} · v{run.version}
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                        <span
                          className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[var(--accent-primary)] tabular-nums"
                          title={lang === 'it' ? 'Tempo trascorso' : 'Elapsed time'}
                        >
                          <Clock className="w-3.5 h-3.5" />
                          {formatElapsed(run.startedAt, nowMs)}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenLogs(run.id)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
                          >
                            <Terminal className="w-3.5 h-3.5" />
                            {t.dashboard.openLiveLogs}
                          </button>
                          {canKill && (
                            <button
                              type="button"
                              disabled={killingRunId === run.id}
                              onClick={() => void handleKillRun(run)}
                              title={t.dashboard.stopRun}
                              className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded-md border border-rose-500/35 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              <Square className="w-3 h-3 fill-current" />
                              <span>{t.dashboard.stopRun}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Subtle live execution activity rail */}
                    <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-700"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>

        <SectionCard title={t.dashboard.upcomingRuns}>
          {!data || data.upcomingJobs.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">{t.common.noData}</div>
          ) : (
            <ul className="divide-y divide-[var(--border-divider)]">
              {data.upcomingJobs.slice(0, 5).map((job) => {
                const runningInstance = activeRunByJobId.get(job.id);
                return (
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
                        runningInstance ? (
                          <button
                            type="button"
                            onClick={() => onOpenLogs(runningInstance.id)}
                            title={t.dashboard.openLiveLogs}
                            className="p-1.5 rounded-md border border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/10 text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/20 cursor-pointer"
                          >
                            <Terminal className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={triggeringJobId === job.id}
                            onClick={() => void handleQuickRun(job)}
                            title={t.dashboard.triggerQuickRun}
                            className="p-1.5 rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer disabled:opacity-40"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  </li>
                );
              })}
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
