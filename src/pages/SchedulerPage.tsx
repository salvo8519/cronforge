import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Lock,
  Pause,
  Play,
  Save,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { BlackoutWindow, HolidayCalendarId, JobItem, MisfirePolicy } from '../types';
import {
  CronScheduleEditor,
  describeCronHuman,
  formatBlackoutSummary,
  formatConcurrencyLabel,
  formatHolidayCalendarLabel,
  formatMisfirePolicyLabel,
  formatMisfireShortLabel,
  formatRelativeNextRun,
  type CronPreviewResult,
} from '../components/CronScheduleEditor';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer, RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime, StatusLabel } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface SchedulerState {
  enabled: boolean;
  pollIntervalSec: number;
  activeLocks: Array<{ runId: string; jobId: string; pid: number | null }>;
}

export function SchedulerPage({ canWrite }: { canWrite: boolean }) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [state, setState] = useState<SchedulerState | null>(null);
  const [jobs, setJobs] = useState<JobItem[]>([]);

  // Interactive schedule builder (top panel)
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [expr, setExpr] = useState('*/15 * * * *');
  const [timezone, setTimezone] = useState('Europe/Rome');
  const [misfirePolicy, setMisfirePolicy] = useState<MisfirePolicy>('SKIP');
  const [misfireGraceSec, setMisfireGraceSec] = useState(60);
  const [holidayCalendar, setHolidayCalendar] = useState<HolidayCalendarId>('none');
  const [blackoutWindows, setBlackoutWindows] = useState<BlackoutWindow[]>([]);
  const [preview, setPreview] = useState<CronPreviewResult | null>(null);
  const [applyingBuilder, setApplyingBuilder] = useState(false);

  // Read-only detail drawer
  const [inspectJob, setInspectJob] = useState<JobItem | null>(null);
  const [inspectPreview, setInspectPreview] = useState<CronPreviewResult | null>(null);

  // Per-job Edit Schedule drawer
  const [editingJob, setEditingJob] = useState<JobItem | null>(null);
  const [editExpr, setEditExpr] = useState('');
  const [editTimezone, setEditTimezone] = useState('Europe/Rome');
  const [editConcurrency, setEditConcurrency] = useState<'FORBID_OVERLAP' | 'ALLOW' | 'REPLACE'>('FORBID_OVERLAP');
  const [editMisfirePolicy, setEditMisfirePolicy] = useState<MisfirePolicy>('SKIP');
  const [editMisfireGraceSec, setEditMisfireGraceSec] = useState(60);
  const [editHolidayCalendar, setEditHolidayCalendar] = useState<HolidayCalendarId>('none');
  const [editBlackoutWindows, setEditBlackoutWindows] = useState<BlackoutWindow[]>([]);
  const [editPreview, setEditPreview] = useState<CronPreviewResult | null>(null);
  const [savingDrawer, setSavingDrawer] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [st, jb] = await Promise.all([
        apiRequest<SchedulerState>('/api/v1/scheduler/state'),
        apiRequest<JobItem[]>('/api/v1/jobs'),
      ]);
      setState(st);
      setJobs(jb);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load schedule');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Live preview for read-only detail drawer
  useEffect(() => {
    if (!inspectJob) {
      setInspectPreview(null);
      return;
    }
    let cancelled = false;
    apiRequest<CronPreviewResult>('/api/v1/cron/preview', {
      method: 'POST',
      body: {
        expression: inspectJob.cronExpression,
        timezone: inspectJob.timezone,
        count: 5,
        holidayCalendar: inspectJob.holidayCalendar ?? 'none',
        blackoutWindows: inspectJob.blackoutWindows ?? [],
      },
    })
      .then((res) => {
        if (!cancelled) setInspectPreview(res);
      })
      .catch(() => {
        if (!cancelled) setInspectPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectJob]);

  const loadJobIntoBuilder = (job: JobItem) => {
    setSelectedJobId(job.id);
    setExpr(job.cronExpression);
    setTimezone(job.timezone);
    setMisfirePolicy(job.misfirePolicy ?? 'SKIP');
    setMisfireGraceSec(job.misfireGraceSec ?? 60);
    setHolidayCalendar(job.holidayCalendar ?? 'none');
    setBlackoutWindows(job.blackoutWindows ?? []);
  };

  const handleSelectBuilderJob = (jobId: string) => {
    setSelectedJobId(jobId);
    const found = jobs.find((j) => j.id === jobId);
    if (found) {
      loadJobIntoBuilder(found);
    }
  };

  const applyScheduleToSelectedJob = async () => {
    if (!selectedJobId || !preview?.valid) return;
    const target = jobs.find((j) => j.id === selectedJobId);
    if (!target) return;
    setApplyingBuilder(true);
    try {
      await apiRequest(`/api/v1/jobs/${target.id}`, {
        method: 'PUT',
        body: {
          cronExpression: expr.trim(),
          timezone,
          misfirePolicy,
          misfireGraceSec,
          holidayCalendar,
          blackoutWindows,
          changeNote: lang === 'it' ? 'Schedule aggiornato dalla sezione Schedule' : 'Schedule updated from Schedule view',
        },
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Schedule aggiornato per "${target.name}"`
          : `Schedule updated for "${target.name}"`
      );
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to update schedule');
    } finally {
      setApplyingBuilder(false);
    }
  };

  const openEditDrawer = (job: JobItem) => {
    setEditingJob(job);
    setEditExpr(job.cronExpression);
    setEditTimezone(job.timezone);
    setEditConcurrency(job.concurrencyPolicy);
    setEditMisfirePolicy(job.misfirePolicy ?? 'SKIP');
    setEditMisfireGraceSec(job.misfireGraceSec ?? 60);
    setEditHolidayCalendar(job.holidayCalendar ?? 'none');
    setEditBlackoutWindows(job.blackoutWindows ?? []);
    setEditPreview(null);
  };

  const saveDrawerSchedule = async () => {
    if (!editingJob || !editPreview?.valid) return;
    setSavingDrawer(true);
    try {
      await apiRequest(`/api/v1/jobs/${editingJob.id}`, {
        method: 'PUT',
        body: {
          cronExpression: editExpr.trim(),
          timezone: editTimezone,
          concurrencyPolicy: editConcurrency,
          misfirePolicy: editMisfirePolicy,
          misfireGraceSec: editMisfireGraceSec,
          holidayCalendar: editHolidayCalendar,
          blackoutWindows: editBlackoutWindows,
          changeNote: lang === 'it' ? 'Schedule aggiornato dalla sezione Schedule' : 'Schedule updated from Schedule view',
        },
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Pianificazione salvata per "${editingJob.name}"`
          : `Schedule saved for "${editingJob.name}"`
      );
      setEditingJob(null);
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save schedule');
    } finally {
      setSavingDrawer(false);
    }
  };

  const toggleGlobalScheduler = async () => {
    if (!state) return;
    try {
      const updated = await apiRequest<SchedulerState>('/api/v1/scheduler/state', {
        method: 'PUT',
        body: { enabled: !state.enabled, pollIntervalSec: state.pollIntervalSec },
      });
      setState(updated);
      pushToast(
        'info',
        updated.enabled
          ? lang === 'it'
            ? 'Pianificazione globale attiva'
            : 'Global schedule active'
          : lang === 'it'
            ? 'Pianificazione globale sospesa'
            : 'Global schedule paused'
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to toggle schedule');
    }
  };

  const toggleJobSchedule = async (job: JobItem) => {
    try {
      await apiRequest(`/api/v1/jobs/${job.id}/toggle`, { method: 'POST' });
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to toggle job');
    }
  };

  const columns: DataTableColumn<JobItem>[] = [
    {
      key: 'name',
      header: lang === 'it' ? 'Attività' : 'Job',
      render: (j) => (
        <div className="min-w-[160px]">
          <div className="font-medium text-[var(--text-primary)]">{j.name}</div>
          <div className="text-[11px] text-[var(--text-muted)]">
            {formatConcurrencyLabel(j.concurrencyPolicy, lang)}
          </div>
        </div>
      ),
    },
    {
      key: 'cron',
      header: lang === 'it' ? 'Quando gira' : 'When it runs',
      render: (j) => (
        <div className="min-w-[160px]">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              loadJobIntoBuilder(j);
            }}
            title={lang === 'it' ? 'Carica nel configuratore sopra' : 'Load in builder above'}
            className="text-left text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
          >
            {describeCronHuman(j.cronExpression, lang)}
          </button>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">
            {j.cronExpression} · {j.timezone}
          </div>
        </div>
      ),
    },
    {
      key: 'rules',
      header: lang === 'it' ? 'Festivi e regole' : 'Holidays & rules',
      render: (j) => {
        const cal = j.holidayCalendar ?? 'none';
        const bwCount = j.blackoutWindows?.length ?? 0;
        const calendarLine =
          cal === 'none' && bwCount === 0
            ? lang === 'it'
              ? 'Nessuna esclusione'
              : 'No exclusions'
            : [
                cal !== 'none'
                  ? lang === 'it'
                    ? `Salta festivi ${cal}`
                    : `Skips ${cal} holidays`
                  : null,
                bwCount > 0
                  ? lang === 'it'
                    ? `${bwCount} ${bwCount === 1 ? 'esclusione' : 'esclusioni'}`
                    : `${bwCount} ${bwCount === 1 ? 'blackout' : 'blackouts'}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ');

        return (
          <div className="min-w-[155px]">
            <div className="text-xs text-[var(--text-primary)]">{calendarLine}</div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {formatMisfireShortLabel(j.misfirePolicy ?? 'SKIP', lang)}
            </div>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t.common.status,
      render: (j) => <StatusLabel status={j.status} />,
    },
    {
      key: 'next',
      header: lang === 'it' ? 'Prossima esecuzione' : 'Next run',
      align: 'right',
      render: (j) => (
        <div className="text-right min-w-[125px]">
          <div className="font-mono text-xs tabular-nums text-[var(--text-primary)]">
            {formatDateTime(j.nextRunAt, lang)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            {j.status === 'PAUSED'
              ? lang === 'it'
                ? 'In pausa'
                : 'Paused'
              : formatRelativeNextRun(j.nextRunAt, lang)}
          </div>
        </div>
      ),
    },
    {
      key: 'toggle',
      header: t.common.actions,
      align: 'right',
      render: (j) =>
        canWrite ? (
          <RowActionMenu
            actions={[
              { label: t.common.edit, onClick: () => openEditDrawer(j) },
              {
                label: j.status === 'PAUSED' ? t.jobs.resume : t.jobs.pause,
                onClick: () => void toggleJobSchedule(j),
              },
            ]}
          />
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.scheduler.title}
        subtitle={t.scheduler.subtitle}
        actions={
          state &&
          canWrite && (
            <button
              type="button"
              onClick={() => void toggleGlobalScheduler()}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md text-white cursor-pointer whitespace-nowrap ${
                state.enabled ? 'bg-amber-600 hover:bg-amber-700' : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {state.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {state.enabled ? t.scheduler.enginePaused : t.scheduler.engineActive}
            </button>
          )
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <SectionCard title={t.scheduler.cronTester} className="lg:col-span-2">
          <div className="space-y-4">
            {canWrite && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pb-3 border-b border-[var(--border-divider)]">
                <select
                  value={selectedJobId}
                  onChange={(e) => handleSelectBuilderJob(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                >
                  <option value="">
                    {lang === 'it'
                      ? 'Seleziona un job per modificarne lo schedule (oppure testa solo un’espressione)...'
                      : 'Select a job to update its schedule (or test an expression only)...'}
                  </option>
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.name} ({j.cronExpression})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedJobId || !preview?.valid || applyingBuilder}
                  onClick={() => void applyScheduleToSelectedJob()}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  {applyingBuilder
                    ? lang === 'it'
                      ? 'Salvataggio...'
                      : 'Saving...'
                    : lang === 'it'
                      ? 'Applica al job'
                      : 'Apply to job'}
                </button>
              </div>
            )}

            <CronScheduleEditor
              lang={lang}
              cronExpression={expr}
              onCronChange={setExpr}
              timezone={timezone}
              onTimezoneChange={setTimezone}
              misfirePolicy={misfirePolicy}
              onMisfirePolicyChange={setMisfirePolicy}
              misfireGraceSec={misfireGraceSec}
              onMisfireGraceSecChange={setMisfireGraceSec}
              holidayCalendar={holidayCalendar}
              onHolidayCalendarChange={setHolidayCalendar}
              blackoutWindows={blackoutWindows}
              onBlackoutWindowsChange={setBlackoutWindows}
              showPreview
              onPreviewChange={setPreview}
            />
          </div>
        </SectionCard>

        <SectionCard title={t.scheduler.activeLocks}>
          {!state || state.activeLocks.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">{t.scheduler.noLocks}</div>
          ) : (
            <ul className="divide-y divide-[var(--border-divider)]">
              {state.activeLocks.map((lock) => (
                <li key={lock.runId} className="py-2 text-xs font-mono flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
                    <Lock className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                    {lock.jobId}
                  </span>
                  <span className="text-[var(--text-muted)]">PID {lock.pid ?? '—'}</span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <SectionCard title={t.scheduler.scheduledJobs} noPadding>
        <DataTable
          columns={columns}
          rows={jobs}
          rowKey={(j) => j.id}
          emptyMessage={t.common.noData}
          onRowClick={(j) => setInspectJob(j)}
        />
      </SectionCard>

      {/* Per-Job Schedule Editor Drawer */}
      <RightDrawer
        open={Boolean(editingJob)}
        onClose={() => setEditingJob(null)}
        title={
          editingJob
            ? lang === 'it'
              ? `Modifica schedule · ${editingJob.name}`
              : `Edit schedule · ${editingJob.name}`
            : ''
        }
        widthClass="max-w-xl"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingJob(null)}
              className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={!editPreview?.valid || savingDrawer}
              onClick={() => void saveDrawerSchedule()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-40"
            >
              <Save className="w-3.5 h-3.5" />
              {savingDrawer ? (lang === 'it' ? 'Salvataggio...' : 'Saving...') : t.common.save}
            </button>
          </div>
        }
      >
        {editingJob && (
          <div className="space-y-4">
            <CronScheduleEditor
              lang={lang}
              compact
              cronExpression={editExpr}
              onCronChange={setEditExpr}
              timezone={editTimezone}
              onTimezoneChange={setEditTimezone}
              misfirePolicy={editMisfirePolicy}
              onMisfirePolicyChange={setEditMisfirePolicy}
              misfireGraceSec={editMisfireGraceSec}
              onMisfireGraceSecChange={setEditMisfireGraceSec}
              holidayCalendar={editHolidayCalendar}
              onHolidayCalendarChange={setEditHolidayCalendar}
              blackoutWindows={editBlackoutWindows}
              onBlackoutWindowsChange={setEditBlackoutWindows}
              showPreview
              onPreviewChange={setEditPreview}
            />

            <div className="pt-3 border-t border-[var(--border-divider)] space-y-1.5">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">{t.jobs.concurrency}</label>
              <select
                value={editConcurrency}
                onChange={(e) => setEditConcurrency(e.target.value as 'FORBID_OVERLAP' | 'ALLOW' | 'REPLACE')}
                className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              >
                <option value="FORBID_OVERLAP">
                  {lang === 'it' ? 'Evita sovrapposizioni (FORBID_OVERLAP)' : 'Forbid overlap (FORBID_OVERLAP)'}
                </option>
                <option value="ALLOW">
                  {lang === 'it' ? 'Consenti parallele (ALLOW)' : 'Allow parallel (ALLOW)'}
                </option>
                <option value="REPLACE">
                  {lang === 'it' ? 'Sostituisci precedente (REPLACE)' : 'Replace running (REPLACE)'}
                </option>
              </select>
            </div>
          </div>
        )}
      </RightDrawer>

      {/* Read-Only Schedule Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectJob)}
        onClose={() => setInspectJob(null)}
        title={inspectJob ? inspectJob.name : ''}
        subtitle={
          inspectJob
            ? `${inspectJob.cronExpression} · ${lang === 'it' ? 'Dettaglio in sola lettura' : 'Read-only detail'}`
            : undefined
        }
        widthClass="max-w-lg"
        footer={
          inspectJob ? (
            <>
              <button
                type="button"
                onClick={() => setInspectJob(null)}
                className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                {t.common.close}
              </button>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => {
                    const target = inspectJob;
                    setInspectJob(null);
                    openEditDrawer(target);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer"
                >
                  {t.common.edit}
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {inspectJob && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'ID', value: inspectJob.id, mono: true },
                { label: t.common.status, value: <StatusLabel status={inspectJob.status} /> },
                {
                  label: lang === 'it' ? 'Frequenza' : 'Frequency',
                  value: `${describeCronHuman(inspectJob.cronExpression, lang)} (${inspectJob.cronExpression})`,
                },
                { label: t.jobs.timezone, value: inspectJob.timezone, mono: true },
                {
                  label: t.jobs.concurrency,
                  value: `${formatConcurrencyLabel(inspectJob.concurrencyPolicy, lang)} (${inspectJob.concurrencyPolicy})`,
                },
                {
                  label: lang === 'it' ? 'Politica misfire' : 'Misfire policy',
                  value: `${formatMisfirePolicyLabel(inspectJob.misfirePolicy ?? 'SKIP', lang)} (grace ${inspectJob.misfireGraceSec ?? 60}s)`,
                },
                {
                  label: lang === 'it' ? 'Calendario festivi' : 'Holiday calendar',
                  value: formatHolidayCalendarLabel(inspectJob.holidayCalendar ?? 'none', lang),
                },
                {
                  label: lang === 'it' ? 'Finestre di esclusione' : 'Blackout windows',
                  value:
                    (inspectJob.blackoutWindows?.length ?? 0) > 0
                      ? inspectJob.blackoutWindows.map((w) => formatBlackoutSummary(w, lang)).join(' · ')
                      : lang === 'it'
                        ? 'Nessuna'
                        : 'None',
                },
                { label: 'Runtime', value: inspectJob.runtime, mono: true },
                {
                  label: lang === 'it' ? 'Prossima esecuzione' : 'Next run',
                  value: formatDateTime(inspectJob.nextRunAt, lang),
                  mono: true,
                },
                {
                  label: lang === 'it' ? 'Ultima esecuzione' : 'Last run',
                  value: formatDateTime(inspectJob.lastRunAt, lang),
                  mono: true,
                },
              ]}
            />
            {inspectPreview?.valid && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  {lang === 'it' ? inspectPreview.descriptionIt : inspectPreview.descriptionEn}
                </div>
                <div className="text-xs text-[var(--text-secondary)]">{t.scheduler.nextFiveRuns}</div>
                <ol className="space-y-1.5 font-mono text-xs tabular-nums">
                  {inspectPreview.nextRuns.map((iso, idx) => (
                    <li
                      key={iso}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    >
                      <CalendarClock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <span className="text-[var(--text-muted)]">#{idx + 1}</span>
                      <span>{formatDateTime(iso, lang)}</span>
                    </li>
                  ))}
                </ol>
                {inspectPreview.skippedSamples && inspectPreview.skippedSamples.length > 0 && (
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1">
                    <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      {lang === 'it' ? 'Esecuzioni saltate da festivi o esclusioni:' : 'Runs skipped by holidays or blackouts:'}
                    </div>
                    {inspectPreview.skippedSamples.map((s) => (
                      <div key={s.timestamp} className="text-[11px] font-mono text-amber-900/90 dark:text-amber-200/90">
                        {formatDateTime(s.timestamp, lang)} — {lang === 'it' ? s.reasonIt : s.reasonEn}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </RightDrawer>
    </div>
  );
}
