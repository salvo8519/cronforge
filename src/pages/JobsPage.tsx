import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Code2, Copy, GitBranch, History, Play, Plus, RotateCcw } from 'lucide-react';
import { ApiError, apiRequest, apiRequestWithMeta } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type {
  AllowedMountItem,
  BlackoutWindow,
  ConcurrencyPolicy,
  ContainerNetworkMode,
  HolidayCalendarId,
  IsolationMode,
  JobItem,
  JobRuntime,
  JobVersionItem,
  MisfirePolicy,
  RemoteAgentItem,
  RunItem,
  SecretItem,
} from '../types';
import { DataTable, FilterBar, TablePagination, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard } from '../components/ui/PageHeader';
import { ConfirmModal, DetailInspector, RightDrawer, RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime, formatDuration, StatusLabel } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';
import {
  CronScheduleEditor,
  describeCronHuman,
  formatBlackoutSummary,
  formatHolidayCalendarLabel,
  formatMisfirePolicyLabel,
} from '../components/CronScheduleEditor';
import {
  getDefaultNativeConnectorJson,
  NativeConnectorForm,
} from '../components/NativeConnectorForm';
import { DagWorkflowPanel } from '../components/DagWorkflowPanel';
import {
  computeLineDiff,
  DEFAULT_IMAGES,
  isNativeRuntime,
  getScriptTemplates,
  type OperationalTemplate,
  type ScriptOnlyRuntime,
} from '../components/jobs/jobTemplates';

interface JobsPageProps {
  canWrite: boolean;
  canRun: boolean;
  canDelete: boolean;
  onOpenLogs: (runId: string) => void;
  onJobsChanged?: () => void;
}

export function JobsPage({ canWrite, canRun, canDelete, onOpenLogs, onJobsChanged }: JobsPageProps) {
  const { t, lang } = useI18n();
  const scriptTemplates = useMemo(() => getScriptTemplates(lang), [lang]);
  const { pushToast } = useToast();
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [dagJobs, setDagJobs] = useState<JobItem[]>([]);
  const [totalJobs, setTotalJobs] = useState(0);
  const [secrets, setSecrets] = useState<SecretItem[]>([]);
  const [mounts, setMounts] = useState<AllowedMountItem[]>([]);
  const [agents, setAgents] = useState<RemoteAgentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [runtimeFilter, setRuntimeFilter] = useState('ALL');
  const [viewMode, setViewMode] = useState<'list' | 'dag'>('list');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedSearch(search.trim()), 220);
    return () => clearTimeout(handle);
  }, [search]);

  // Read-only detail drawer state
  const [inspectJob, setInspectJob] = useState<JobItem | null>(null);

  // Editor drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<JobItem | null>(null);
  const [drawerTab, setDrawerTab] = useState<'general' | 'versions'>('general');
  const [versions, setVersions] = useState<JobVersionItem[]>([]);
  const [compareVersion, setCompareVersion] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<JobItem | null>(null);
  const [activeTemplateRequiredSecrets, setActiveTemplateRequiredSecrets] = useState<string[]>([]);

  // Form fields
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [runtime, setRuntime] = useState<JobRuntime>('bash');
  const [cronExpression, setCronExpression] = useState('*/15 * * * *');
  const [timezone, setTimezone] = useState('Europe/Rome');
  const [misfirePolicy, setMisfirePolicy] = useState<MisfirePolicy>('SKIP');
  const [misfireGraceSec, setMisfireGraceSec] = useState(60);
  const [holidayCalendar, setHolidayCalendar] = useState<HolidayCalendarId>('none');
  const [blackoutWindows, setBlackoutWindows] = useState<BlackoutWindow[]>([]);
  const [timeoutSeconds, setTimeoutSeconds] = useState(30);
  const [maxRetries, setMaxRetries] = useState(1);
  const [retryBackoffSec, setRetryBackoffSec] = useState(5);
  const [concurrencyPolicy, setConcurrencyPolicy] = useState<ConcurrencyPolicy>('FORBID_OVERLAP');
  const [expectedExitCode, setExpectedExitCode] = useState(0);
  const [workingDir, setWorkingDir] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [selectedSecrets, setSelectedSecrets] = useState<string[]>([]);
  const [isolationMode, setIsolationMode] = useState<IsolationMode>('local');
  const [containerImage, setContainerImage] = useState('alpine:3.20');
  const [memoryLimitMb, setMemoryLimitMb] = useState(256);
  const [cpuLimit, setCpuLimit] = useState(0.5);
  const [networkMode, setNetworkMode] = useState<ContainerNetworkMode>('none');
  const [selectedMountIds, setSelectedMountIds] = useState<string[]>([]);
  const [targetAgentTag, setTargetAgentTag] = useState('');
  const [scriptBody, setScriptBody] = useState(() => getScriptTemplates(lang)[1].body);
  const [httpUrl, setHttpUrl] = useState('');
  const [httpMethod, setHttpMethod] = useState('GET');
  const [changeNote, setChangeNote] = useState('');

  const loadAuxMetadata = useCallback(async () => {
    try {
      const [secretsData, mountsData, agentsResp] = await Promise.all([
        apiRequest<SecretItem[]>('/api/v1/secrets').catch(() => [] as SecretItem[]),
        apiRequest<AllowedMountItem[]>('/api/v1/security/mounts').catch(() => [] as AllowedMountItem[]),
        apiRequest<{ agents: RemoteAgentItem[] }>('/api/v1/security/agents').catch(() => ({ agents: [] as RemoteAgentItem[] })),
      ]);
      setSecrets(secretsData);
      setMounts(mountsData.filter((m) => m.enabled));
      setAgents(agentsResp.agents);
    } catch {
      // ignore non-fatal auxiliary fetch errors
    }
  }, []);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (runtimeFilter !== 'ALL') qs.set('runtime', runtimeFilter);
      if (debouncedSearch) qs.set('q', debouncedSearch);

      const { data, meta } = await apiRequestWithMeta<JobItem[]>(`/api/v1/jobs?${qs.toString()}`);
      setJobs(data);
      setTotalJobs(typeof meta?.total === 'number' ? meta.total : data.length);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load jobs');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, runtimeFilter, debouncedSearch, pushToast]);

  useEffect(() => {
    void loadAuxMetadata();
  }, [loadAuxMetadata]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (viewMode !== 'dag') return;
    void apiRequest<JobItem[]>('/api/v1/jobs?page=1&pageSize=200')
      .then((list) => setDagJobs(list))
      .catch(() => {});
  }, [viewMode]);

  const availableAgentTags = useMemo(() => {
    const set = new Set<string>();
    for (const a of agents) {
      for (const tg of a.tags) set.add(tg);
    }
    return Array.from(set).sort();
  }, [agents]);

  const configuredSecretKeys = useMemo(() => new Set(secrets.map((s) => s.keyName)), [secrets]);

  const openCreateDrawer = () => {
    setEditingJob(null);
    setDrawerTab('general');
    setVersions([]);
    setActiveTemplateRequiredSecrets([]);
    setName('');
    setDescription('');
    setRuntime('bash');
    setCronExpression('*/15 * * * *');
    setTimezone('Europe/Rome');
    setMisfirePolicy('SKIP');
    setMisfireGraceSec(60);
    setHolidayCalendar('none');
    setBlackoutWindows([]);
    setTimeoutSeconds(30);
    setMaxRetries(1);
    setRetryBackoffSec(5);
    setConcurrencyPolicy('FORBID_OVERLAP');
    setExpectedExitCode(0);
    setWorkingDir('');
    setTagsText('operations, bash');
    setSelectedSecrets(['APP_ENV']);
    setIsolationMode('local');
    setContainerImage('alpine:3.20');
    setMemoryLimitMb(256);
    setCpuLimit(0.5);
    setNetworkMode('none');
    setSelectedMountIds([]);
    setTargetAgentTag('');
    setScriptBody(scriptTemplates[1].body);
    setHttpUrl('');
    setHttpMethod('GET');
    setChangeNote('Initial version');
    setDrawerOpen(true);
  };

  const openEditDrawer = async (job: JobItem, tab: 'general' | 'versions' = 'general') => {
    setEditingJob(job);
    setDrawerTab(tab);
    setActiveTemplateRequiredSecrets([]);
    setName(job.name);
    setDescription(job.description);
    setRuntime(job.runtime);
    setCronExpression(job.cronExpression);
    setTimezone(job.timezone);
    setMisfirePolicy(job.misfirePolicy ?? 'SKIP');
    setMisfireGraceSec(job.misfireGraceSec ?? 60);
    setHolidayCalendar(job.holidayCalendar ?? 'none');
    setBlackoutWindows(job.blackoutWindows ?? []);
    setTimeoutSeconds(job.timeoutSeconds);
    setMaxRetries(job.maxRetries);
    setRetryBackoffSec(job.retryBackoffSec);
    setConcurrencyPolicy(job.concurrencyPolicy);
    setExpectedExitCode(job.expectedExitCode);
    setWorkingDir(job.workingDir ?? '');
    setTagsText(job.tags.join(', '));
    setSelectedSecrets(job.secretKeys);
    setIsolationMode(job.isolationMode);
    setContainerImage(
      job.containerImage ||
        (job.runtime !== 'http' && !isNativeRuntime(job.runtime)
          ? DEFAULT_IMAGES[job.runtime as ScriptOnlyRuntime]
          : '')
    );
    setMemoryLimitMb(job.memoryLimitMb);
    setCpuLimit(job.cpuLimit);
    setNetworkMode(job.networkMode);
    setSelectedMountIds(job.allowedMountIds);
    setTargetAgentTag(job.targetAgentTag ?? '');
    setScriptBody(job.scriptBody);
    setHttpUrl(job.httpUrl ?? '');
    setHttpMethod(job.httpMethod ?? 'GET');
    setChangeNote('');
    setDrawerOpen(true);

    try {
      const vers = await apiRequest<JobVersionItem[]>(`/api/v1/jobs/${job.id}/versions`);
      setVersions(vers);
      setCompareVersion(vers.length > 1 ? vers[1].version : vers[0]?.version ?? null);
    } catch {
      setVersions([]);
    }
  };

  const applyTemplate = (tpl: OperationalTemplate) => {
    setRuntime(tpl.runtime);
    setCronExpression(tpl.cron);
    setIsolationMode(tpl.isolationMode);
    setNetworkMode(tpl.networkMode);
    setContainerImage(tpl.recommendedImage);
    setScriptBody(tpl.body);
    setActiveTemplateRequiredSecrets(tpl.requiredSecrets);
    // Auto-select matching secrets already configured in Vault
    const autoBind = tpl.requiredSecrets.filter((k) => configuredSecretKeys.has(k));
    if (autoBind.length > 0) {
      setSelectedSecrets((prev) => Array.from(new Set([...prev, ...autoBind])));
    }
    // Auto-select first enabled allowlisted mount for native connectors when none chosen
    if (isNativeRuntime(tpl.runtime) && selectedMountIds.length === 0 && mounts.length > 0) {
      setSelectedMountIds([mounts[0].id]);
    }
    if (!name.trim()) {
      setName(tpl.label);
    }
  };

  const handleRuntimeChange = (nextRuntime: JobRuntime) => {
    setRuntime(nextRuntime);
    if (isNativeRuntime(nextRuntime)) {
      setIsolationMode('local');
      setScriptBody(getDefaultNativeConnectorJson(nextRuntime, mounts[0]?.hostPath));
      if (selectedMountIds.length === 0 && mounts.length > 0) {
        setSelectedMountIds([mounts[0].id]);
      }
    } else if (nextRuntime !== 'http') {
      setContainerImage(DEFAULT_IMAGES[nextRuntime as ScriptOnlyRuntime]);
    }
  };

  const handleSaveJob = async () => {
    setSaving(true);
    try {
      const payload = {
        name,
        description,
        runtime,
        cronExpression,
        timezone,
        misfirePolicy,
        misfireGraceSec: Number(misfireGraceSec),
        holidayCalendar,
        blackoutWindows,
        timeoutSeconds: Number(timeoutSeconds),
        maxRetries: Number(maxRetries),
        retryBackoffSec: Number(retryBackoffSec),
        concurrencyPolicy,
        expectedExitCode: Number(expectedExitCode),
        workingDir: workingDir.trim() || null,
        tags: tagsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        secretKeys: selectedSecrets,
        isolationMode: runtime === 'http' || isNativeRuntime(runtime) ? 'local' : isolationMode,
        containerImage:
          runtime !== 'http' && !isNativeRuntime(runtime) && isolationMode === 'docker'
            ? containerImage.trim() || null
            : null,
        memoryLimitMb: Number(memoryLimitMb),
        cpuLimit: Number(cpuLimit),
        networkMode,
        allowedMountIds:
          isNativeRuntime(runtime) || (runtime !== 'http' && isolationMode === 'docker')
            ? selectedMountIds
            : [],
        targetAgentTag: runtime === 'http' ? null : targetAgentTag.trim() || null,
        scriptBody: runtime === 'http' ? httpUrl : scriptBody,
        httpUrl: runtime === 'http' ? httpUrl : null,
        httpMethod: runtime === 'http' ? httpMethod : null,
        changeNote: changeNote.trim() || undefined,
      };

      if (editingJob) {
        await apiRequest(`/api/v1/jobs/${editingJob.id}`, { method: 'PUT', body: payload });
        pushToast('success', `${name} updated`);
      } else {
        await apiRequest('/api/v1/jobs', { method: 'POST', body: payload });
        pushToast('success', `${name} created`);
      }
      setDrawerOpen(false);
      await loadJobs();
      onJobsChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async (job: JobItem, dryRun = false) => {
    try {
      const run = await apiRequest<RunItem>(`/api/v1/jobs/${job.id}/run`, {
        method: 'POST',
        body: { dryRun },
      });
      pushToast('success', `${dryRun ? 'Dry Run' : 'Run'}: ${job.name} (${run.id})`);
      onOpenLogs(run.id);
      void loadJobs();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONCURRENCY_CONFLICT') {
        pushToast(
          'info',
          lang === 'it'
            ? `"${job.name}" è già in esecuzione (blocco sovrapposizione attivo).`
            : `"${job.name}" is already running (overlap lock active).`
        );
      } else {
        pushToast('error', err instanceof Error ? err.message : 'Execution trigger failed');
      }
    }
  };

  const handleToggle = async (job: JobItem) => {
    try {
      await apiRequest(`/api/v1/jobs/${job.id}/toggle`, { method: 'POST' });
      await loadJobs();
      onJobsChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Toggle failed');
    }
  };

  const handleClone = async (job: JobItem) => {
    try {
      await apiRequest(`/api/v1/jobs/${job.id}/clone`, { method: 'POST' });
      pushToast('success', `${job.name} cloned`);
      await loadJobs();
      onJobsChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Clone failed');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/api/v1/jobs/${deleteTarget.id}`, { method: 'DELETE' });
      pushToast('success', `${deleteTarget.name} deleted`);
      setDeleteTarget(null);
      await loadJobs();
      onJobsChanged?.();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleRollback = async (version: number) => {
    if (!editingJob) return;
    try {
      const updated = await apiRequest<JobItem>(`/api/v1/jobs/${editingJob.id}/rollback`, {
        method: 'POST',
        body: { version },
      });
      pushToast('success', `Rolled back to v${version} (now v${updated.currentVersion})`);
      await openEditDrawer(updated, 'versions');
      await loadJobs();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Rollback failed');
    }
  };

  const lineNumbers = useMemo(() => {
    const count = Math.max(12, scriptBody.split('\n').length);
    return Array.from({ length: count }, (_, i) => i + 1).join('\n');
  }, [scriptBody]);

  const diffPreview = useMemo(() => {
    if (!versions.length || compareVersion === null) return [];
    const latest = versions[0];
    const target = versions.find((v) => v.version === compareVersion);
    if (!latest || !target) return [];
    return computeLineDiff(target.scriptBody, latest.scriptBody);
  }, [versions, compareVersion]);

  const columns: DataTableColumn<JobItem>[] = [
    {
      key: 'name',
      header: 'Job',
      render: (j) => (
        <div className="min-w-0">
          <div className="font-medium text-[var(--text-primary)]">{j.name}</div>
          <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5 flex-wrap">
            <span className="font-mono">{j.slug}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">v{j.currentVersion}</span>
            {j.targetAgentTag && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[var(--accent-primary)]">agent:{j.targetAgentTag}</span>
              </>
            )}
            {j.tags.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{j.tags.join(' / ')}</span>
              </>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t.common.status,
      render: (j) => <StatusLabel status={j.status} />,
    },
    {
      key: 'runtime',
      header: 'Runtime / Sandbox',
      render: (j) => (
        <div className="font-mono text-xs">
          <div className="text-[var(--text-secondary)]">
            {j.runtime}
            <span className="text-[var(--text-muted)]">
              {' '}
              · {isNativeRuntime(j.runtime) ? 'zero-python' : j.isolationMode === 'docker' ? 'docker' : 'local'}
            </span>
          </div>
          {j.isolationMode === 'docker' && (
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {j.memoryLimitMb}MB · {j.cpuLimit}vCPU
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'cron',
      header: 'Schedule',
      render: (j) => {
        const cal = j.holidayCalendar ?? 'none';
        const bwCount = j.blackoutWindows?.length ?? 0;
        const mf = j.misfirePolicy ?? 'SKIP';
        const extras = [
          cal !== 'none' ? `${lang === 'it' ? 'festivi' : 'holidays'}:${cal}` : null,
          bwCount > 0 ? `${bwCount} blk` : null,
          mf !== 'SKIP' ? mf : null,
        ].filter(Boolean);
        return (
          <div className="text-xs">
            <div className="font-medium text-[var(--text-primary)]">{describeCronHuman(j.cronExpression, lang)}</div>
            <div className="font-mono text-[11px] text-[var(--text-muted)]">
              {j.cronExpression} · {j.timezone}
              {extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}
            </div>
          </div>
        );
      },
    },
    {
      key: 'lastRun',
      header: 'Last Run',
      render: (j) => (
        <div className="text-xs">
          <div className="font-mono tabular-nums">{formatDateTime(j.lastRunAt, lang)}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
            avg {formatDuration(j.avgDurationMs)}
          </div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (j) => (
        <RowActionMenu
          actions={[
            { label: t.jobs.runNow, onClick: () => void handleRun(j, false), disabled: !canRun },
            { label: t.jobs.dryRun, onClick: () => void handleRun(j, true), disabled: !canRun },
            { label: t.common.edit, onClick: () => void openEditDrawer(j, 'general'), disabled: !canWrite },
            { label: t.jobs.versions, onClick: () => void openEditDrawer(j, 'versions') },
            {
              label: j.status === 'PAUSED' ? t.jobs.resume : t.jobs.pause,
              onClick: () => void handleToggle(j),
              disabled: !canWrite,
            },
            { label: t.jobs.clone, onClick: () => void handleClone(j), disabled: !canWrite },
            { label: t.common.delete, onClick: () => setDeleteTarget(j), danger: true, disabled: !canDelete },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.jobs.title}
        subtitle={t.jobs.subtitle}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-default)]">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`px-2.5 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  viewMode === 'list'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {lang === 'it' ? 'Lista Job' : 'Jobs List'}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('dag')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  viewMode === 'dag'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" />
                Workflow DAG
              </button>
            </div>
            {canWrite && (
              <button
                type="button"
                onClick={openCreateDrawer}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {t.jobs.newJob}
              </button>
            )}
          </div>
        }
      />

      {viewMode === 'dag' ? (
        <DagWorkflowPanel
          jobs={dagJobs.length > 0 ? dagJobs : jobs}
          canWrite={canWrite}
          canRun={canRun}
          lang={lang}
          onOpenLogs={onOpenLogs}
        />
      ) : (
        <SectionCard noPadding>
        <FilterBar searchValue={search} onSearchChange={(v) => { setSearch(v); setPage(1); }} searchPlaceholder={t.common.search}>
          <div className="flex items-center gap-1 bg-[var(--bg-subtle)] p-0.5 rounded-md">
            {['ALL', 'ACTIVE', 'PAUSED', 'FAILING'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => { setStatusFilter(st); setPage(1); }}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {st === 'ALL' ? t.common.all : st}
              </button>
            ))}
          </div>

          <select
            value={runtimeFilter}
            onChange={(e) => { setRuntimeFilter(e.target.value); setPage(1); }}
            aria-label="Filter runtime"
            className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            <option value="ALL">Runtime: {t.common.all}</option>
            <option value="native_files">native_files (Zero Python)</option>
            <option value="native_sftp">native_sftp (Zero Python)</option>
            <option value="native_email">native_email (Zero Python)</option>
            <option value="bash">bash</option>
            <option value="python3">python3</option>
            <option value="node">node</option>
            <option value="powershell">powershell</option>
            <option value="http">http</option>
          </select>
        </FilterBar>

        <DataTable
          columns={columns}
          rows={jobs}
          rowKey={(j) => j.id}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(j) => setInspectJob(j)}
        />
        <TablePagination
          page={page}
          pageSize={pageSize}
          total={totalJobs}
          onPageChange={setPage}
          pageSizeOptions={[15, 25, 50, 100]}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
        </SectionCard>
      )}

      {/* Script Studio Editor & Versioning Drawer */}
      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        widthClass="max-w-4xl"
        title={editingJob ? `${t.jobs.editorTitleEdit}: ${editingJob.name}` : t.jobs.editorTitleNew}
        subtitle={editingJob ? `${editingJob.slug} · v${editingJob.currentVersion}` : 'Bash, Python 3, Node.js, PowerShell, or HTTP'}
        footer={
          drawerTab === 'general' && canWrite ? (
            <>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                disabled={saving || !name.trim()}
                onClick={() => void handleSaveJob()}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
              >
                {saving ? t.common.loading : t.common.save}
              </button>
            </>
          ) : undefined
        }
      >
        {editingJob && (
          <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] rounded-md mb-5 w-fit">
            <button
              type="button"
              onClick={() => setDrawerTab('general')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                drawerTab === 'general'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              {t.jobs.tabGeneral}
            </button>
            <button
              type="button"
              onClick={() => setDrawerTab('versions')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                drawerTab === 'versions'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              {t.jobs.tabVersions} ({versions.length})
            </button>
          </div>
        )}

        {drawerTab === 'general' ? (
          <div className="space-y-4">
            {editingJob && (
              <div className="px-3 py-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2 flex-wrap">
                <div className="min-w-0 text-xs">
                  <div className="font-medium text-[var(--text-primary)]">
                    {lang === 'it' ? 'Trigger Asincrono REST API (202 Accepted)' : 'Async Dispatch REST API (202 Accepted)'}
                  </div>
                  <code className="font-mono text-[11px] text-[var(--text-muted)] break-all">
                    POST /api/v1/jobs/{editingJob.id}/dispatch → GET /api/v1/runs/&lt;runId&gt;/status
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://cronforge.example.com';
                    const cmd = `curl -sS -X POST "${origin}/api/v1/jobs/${editingJob.id}/dispatch" -H "Authorization: Bearer <API_KEY>" -H "Content-Type: application/json" -d '{"correlationId":"nas-batch-001"}'`;
                    void navigator.clipboard.writeText(cmd);
                    pushToast('success', t.common.copied);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--accent-primary)] cursor-pointer shrink-0"
                >
                  <Copy className="w-3 h-3" />
                  curl
                </button>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.name}</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Nightly SFTP Export"
                  className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.runtime}</label>
                <select
                  value={runtime}
                  onChange={(e) => handleRuntimeChange(e.target.value as JobRuntime)}
                  className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-mono"
                >
                  <optgroup label={lang === 'it' ? 'Connettori Nativi (Zero Python)' : 'Native Connectors (Zero Python)'}>
                    <option value="native_files">native_files — File, Zip & Rinomina</option>
                    <option value="native_sftp">native_sftp — SFTP / SSH2 Sync</option>
                    <option value="native_email">native_email — Email SMTP + Zip</option>
                  </optgroup>
                  <optgroup label={lang === 'it' ? 'Script & HTTP' : 'Scripts & HTTP'}>
                    <option value="bash">bash</option>
                    <option value="python3">python3</option>
                    <option value="node">node</option>
                    <option value="powershell">powershell (Windows / pwsh)</option>
                    <option value="http">http</option>
                  </optgroup>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.description}</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              />
            </div>

            {/* Guided Operational Templates + Monospace Editor */}
            {runtime === 'http' ? (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Method</label>
                  <select
                    value={httpMethod}
                    onChange={(e) => setHttpMethod(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                  >
                    <option>GET</option>
                    <option>POST</option>
                    <option>PUT</option>
                    <option>HEAD</option>
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Target URL (SSRF-guarded)</label>
                  <input
                    type="url"
                    value={httpUrl}
                    onChange={(e) => setHttpUrl(e.target.value)}
                    placeholder="https://api.example.com/health"
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-medium text-[var(--text-secondary)]">{t.jobs.scriptCode}</label>
                  <span className="text-[11px] text-[var(--text-muted)]">{t.jobs.templates}:</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {scriptTemplates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      className="px-2 py-1 text-[11px] rounded border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>

                {/* Required Vault Secrets Verification Strip for Guided Templates */}
                {activeTemplateRequiredSecrets.length > 0 && (
                  <div className="px-3 py-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] text-xs flex items-center gap-3 flex-wrap">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      {lang === 'it' ? 'Verifica Segreti Vault:' : 'Vault Secrets Check:'}
                    </span>
                    {activeTemplateRequiredSecrets.map((key) => {
                      const present = configuredSecretKeys.has(key);
                      return (
                        <span
                          key={key}
                          className={`inline-flex items-center gap-1 font-mono text-[11px] ${
                            present ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {present ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                          {key}
                        </span>
                      );
                    })}
                  </div>
                )}

                {isNativeRuntime(runtime) && (
                  <NativeConnectorForm
                    runtime={runtime}
                    valueJson={scriptBody}
                    onChangeJson={setScriptBody}
                    mounts={mounts}
                    configuredSecretKeys={configuredSecretKeys}
                    selectedMountIds={selectedMountIds}
                    selectedSecretKeys={selectedSecrets}
                    jobId={editingJob?.id ?? null}
                    lang={lang}
                  />
                )}

                <div className="flex rounded-md border border-[#293545] bg-[#0f141a] overflow-hidden font-mono text-xs leading-[1.6]">
                  <pre
                    aria-hidden="true"
                    className="select-none py-3 px-2.5 text-right text-[#64748b] bg-[#161d26] border-r border-[#293545] min-w-[2.75rem]"
                  >
                    {lineNumbers}
                  </pre>
                  <textarea
                    value={scriptBody}
                    onChange={(e) => setScriptBody(e.target.value)}
                    spellCheck={false}
                    rows={isNativeRuntime(runtime) ? 8 : 13}
                    className="flex-1 p-3 bg-transparent text-[#f1f5f9] focus:outline-none resize-y cf-scroll"
                  />
                </div>
              </div>
            )}

            {/* Sandbox Isolation, Allowlisted Mounts & Remote Agent Routing */}
            {runtime !== 'http' && (
              <div className="p-3.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {!isNativeRuntime(runtime) ? (
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                        {t.jobs.isolationMode}
                      </label>
                      <select
                        value={isolationMode}
                        onChange={(e) => setIsolationMode(e.target.value as IsolationMode)}
                        className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      >
                        <option value="local">{t.jobs.isolationLocal}</option>
                        <option value="docker">{t.jobs.isolationDocker}</option>
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                        {t.jobs.allowedMounts}
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {mounts.map((m) => {
                          const checked = selectedMountIds.includes(m.id);
                          return (
                            <label
                              key={m.id}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-mono cursor-pointer ${
                                checked
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                                  : 'border-[var(--border-default)] text-[var(--text-secondary)]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedMountIds((prev) =>
                                    checked ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                                  )
                                }
                                className="accent-[var(--accent-primary)]"
                              />
                              {m.hostPath} ({m.accessMode})
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      {t.jobs.executionTarget}
                    </label>
                    <input
                      type="text"
                      list="cf-agent-tags-list"
                      value={targetAgentTag}
                      onChange={(e) => setTargetAgentTag(e.target.value)}
                      placeholder={`${t.jobs.targetLocal} (${t.jobs.targetPlaceholderHint})`}
                      className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                    />
                    <datalist id="cf-agent-tags-list">
                      {availableAgentTags.map((tg) => (
                        <option key={tg} value={tg} />
                      ))}
                    </datalist>
                  </div>
                </div>

                {!isNativeRuntime(runtime) && isolationMode === 'docker' && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                          {t.jobs.containerImage}
                        </label>
                        <input
                          type="text"
                          value={containerImage}
                          onChange={(e) => setContainerImage(e.target.value)}
                          placeholder={DEFAULT_IMAGES[runtime as ScriptOnlyRuntime]}
                          className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                          {t.jobs.memoryLimit}
                        </label>
                        <input
                          type="number"
                          min={64}
                          max={16384}
                          value={memoryLimitMb}
                          onChange={(e) => setMemoryLimitMb(Number(e.target.value))}
                          className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                          {t.jobs.cpuLimit}
                        </label>
                        <input
                          type="number"
                          step="0.25"
                          min={0.1}
                          max={16}
                          value={cpuLimit}
                          onChange={(e) => setCpuLimit(Number(e.target.value))}
                          className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                          {t.jobs.networkMode}
                        </label>
                        <select
                          value={networkMode}
                          onChange={(e) => setNetworkMode(e.target.value as ContainerNetworkMode)}
                          className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                        >
                          <option value="none">none (air-gapped)</option>
                          <option value="bridge">bridge (SFTP / SMTP / API)</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                          {t.jobs.allowedMounts}
                        </label>
                        {mounts.length === 0 ? (
                          <div className="text-[11px] text-[var(--text-muted)] py-1.5">
                            {lang === 'it'
                              ? 'Nessun mount configurato in Sicurezza → Sandbox & Percorsi.'
                              : 'No allowlisted mounts configured in Security → Sandbox & Paths.'}
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {mounts.map((m) => {
                              const checked = selectedMountIds.includes(m.id);
                              return (
                                <label
                                  key={m.id}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs font-mono cursor-pointer ${
                                    checked
                                      ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                                      : 'border-[var(--border-default)] text-[var(--text-secondary)]'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedMountIds((prev) =>
                                        checked ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                                      )
                                    }
                                    className="accent-[var(--accent-primary)]"
                                  />
                                  {m.containerPath} ({m.accessMode})
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Schedule: Optional Guided Visual Builder or Manual Cron + Holidays/Blackouts/Misfire */}
            <div className="p-3.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {lang === 'it' ? 'Pianificazione, Festivi e Misfire' : 'Schedule, Holidays & Misfire Policy'}
                </span>
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">{t.jobs.concurrency}</label>
                  <select
                    value={concurrencyPolicy}
                    onChange={(e) => setConcurrencyPolicy(e.target.value as ConcurrencyPolicy)}
                    className="px-2.5 py-1 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                  >
                    <option value="FORBID_OVERLAP">FORBID_OVERLAP</option>
                    <option value="ALLOW">ALLOW</option>
                    <option value="REPLACE">REPLACE</option>
                  </select>
                </div>
              </div>
              <CronScheduleEditor
                lang={lang}
                compact
                cronExpression={cronExpression}
                onCronChange={setCronExpression}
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
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.timeout}</label>
                <input
                  type="number"
                  min={1}
                  max={3600}
                  value={timeoutSeconds}
                  onChange={(e) => setTimeoutSeconds(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.maxRetries}</label>
                <input
                  type="number"
                  min={0}
                  max={10}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.retryBackoff}</label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={retryBackoffSec}
                  onChange={(e) => setRetryBackoffSec(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.expectedExit}</label>
                <input
                  type="number"
                  value={expectedExitCode}
                  onChange={(e) => setExpectedExitCode(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.tags}</label>
                <input
                  type="text"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.workingDir}</label>
                <input
                  type="text"
                  value={workingDir}
                  onChange={(e) => setWorkingDir(e.target.value)}
                  placeholder="/tmp"
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            </div>

            {/* Vault Secret Binding */}
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {t.jobs.vaultSecrets}
              </label>
              <div className="flex flex-wrap gap-2">
                {secrets.map((sec) => {
                  const checked = selectedSecrets.includes(sec.keyName);
                  return (
                    <label
                      key={sec.id}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs font-mono cursor-pointer ${
                        checked
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-default)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedSecrets((prev) =>
                            checked ? prev.filter((k) => k !== sec.keyName) : [...prev, sec.keyName]
                          )
                        }
                        className="accent-[var(--accent-primary)]"
                      />
                      {sec.keyName}
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.jobs.changeNote}</label>
              <input
                type="text"
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                placeholder="Describe what changed in this script revision..."
                className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="divide-y divide-[var(--border-divider)] border border-[var(--border-default)] rounded-md">
              {versions.map((ver) => (
                <div key={ver.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--text-primary)] flex items-center gap-2">
                      <span className="font-mono font-semibold">v{ver.version}</span>
                      <span>{ver.changeNote || '—'}</span>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)]">
                      sha256:{ver.scriptSha256.slice(0, 12)} · {ver.createdBy} · {formatDateTime(ver.createdAt, lang)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setCompareVersion(ver.version)}
                      className={`px-2.5 py-1 text-xs rounded border cursor-pointer ${
                        compareVersion === ver.version
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-default)] text-[var(--text-secondary)]'
                      }`}
                    >
                      Diff vs v{versions[0]?.version}
                    </button>
                    {canWrite && editingJob && ver.version !== editingJob.currentVersion && (
                      <button
                        type="button"
                        onClick={() => void handleRollback(ver.version)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {t.jobs.rollback}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {diffPreview.length > 0 && (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5 font-mono">
                  Diff: v{compareVersion} → v{versions[0]?.version}
                </div>
                <div className="rounded-md border border-[#293545] bg-[#0f141a] p-3 font-mono text-xs overflow-x-auto cf-scroll">
                  {diffPreview.map((line, i) => (
                    <div
                      key={i}
                      className={`px-2 py-0.5 whitespace-pre ${
                        line.type === 'add'
                          ? 'bg-emerald-950/60 text-emerald-300'
                          : line.type === 'del'
                            ? 'bg-rose-950/60 text-rose-300'
                            : 'text-slate-300'
                      }`}
                    >
                      {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
                      {line.text}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </RightDrawer>

      {/* Read-Only Job Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectJob)}
        onClose={() => setInspectJob(null)}
        widthClass="max-w-2xl"
        title={inspectJob ? inspectJob.name : ''}
        subtitle={
          inspectJob
            ? `${inspectJob.slug} · v${inspectJob.currentVersion} · ${lang === 'it' ? 'Dettaglio in sola lettura' : 'Read-only detail'}`
            : undefined
        }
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
                    void openEditDrawer(target, 'general');
                  }}
                  className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                >
                  {t.common.edit}
                </button>
              )}
              {canRun && (
                <button
                  type="button"
                  onClick={() => {
                    const target = inspectJob;
                    setInspectJob(null);
                    void handleRun(target, false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  {t.jobs.runNow}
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
                { label: 'Runtime', value: inspectJob.runtime, mono: true },
                { label: t.jobs.cronExpr, value: `${inspectJob.cronExpression} (${inspectJob.timezone})`, mono: true },
                { label: t.jobs.concurrency, value: inspectJob.concurrencyPolicy, mono: true },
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
                {
                  label: lang === 'it' ? 'Isolamento / Target' : 'Isolation / Target',
                  value: inspectJob.targetAgentTag
                    ? `agent:${inspectJob.targetAgentTag}`
                    : inspectJob.isolationMode === 'docker'
                      ? `docker (${inspectJob.containerImage || 'default'})`
                      : inspectJob.isolationMode,
                  mono: true,
                },
                {
                  label: lang === 'it' ? 'Timeout e retry' : 'Timeout & retries',
                  value: `${inspectJob.timeoutSeconds}s · max ${inspectJob.maxRetries} retry (backoff ${inspectJob.retryBackoffSec}s)`,
                  mono: true,
                },
                {
                  label: lang === 'it' ? 'Prossima esecuzione' : 'Next run',
                  value: formatDateTime(inspectJob.nextRunAt, lang),
                  mono: true,
                },
                {
                  label: lang === 'it' ? 'Ultima esecuzione' : 'Last run',
                  value: inspectJob.lastRunAt
                    ? `${formatDateTime(inspectJob.lastRunAt, lang)} · ${inspectJob.lastRunStatus ?? '—'}`
                    : '—',
                  mono: true,
                },
                {
                  label: lang === 'it' ? 'Durata media' : 'Average duration',
                  value: formatDuration(inspectJob.avgDurationMs),
                  mono: true,
                },
                {
                  label: lang === 'it' ? 'Tag' : 'Tags',
                  value: inspectJob.tags.length > 0 ? inspectJob.tags.join(', ') : '—',
                },
                {
                  label: lang === 'it' ? 'Segreti collegati' : 'Bound secrets',
                  value: inspectJob.secretKeys.length > 0 ? inspectJob.secretKeys.join(', ') : '—',
                  mono: true,
                },
              ]}
            />

            {inspectJob.description && (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {lang === 'it' ? 'Descrizione' : 'Description'}
                </div>
                <p className="text-xs text-[var(--text-primary)] leading-relaxed">{inspectJob.description}</p>
              </div>
            )}

            {inspectJob.runtime === 'http' && inspectJob.httpUrl ? (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">HTTP Request</div>
                <pre className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-default)] text-xs font-mono text-[var(--text-primary)] overflow-x-auto">
                  {`${inspectJob.httpMethod || 'GET'} ${inspectJob.httpUrl}`}
                </pre>
              </div>
            ) : (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {isNativeRuntime(inspectJob.runtime)
                    ? lang === 'it'
                      ? 'Configurazione connettore (sola lettura)'
                      : 'Connector configuration (read-only)'
                    : lang === 'it'
                      ? 'Script (sola lettura)'
                      : 'Script (read-only)'}
                </div>
                <pre className="p-3 rounded-md bg-[#0f141a] text-slate-200 border border-[#293545] text-xs font-mono overflow-x-auto max-h-80 cf-scroll whitespace-pre-wrap break-words">
                  {inspectJob.scriptBody || '—'}
                </pre>
              </div>
            )}
          </div>
        )}
      </RightDrawer>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={t.jobs.deleteConfirmTitle}
        description={t.jobs.deleteConfirmDesc}
        confirmLabel={t.common.delete}
        cancelLabel={t.common.cancel}
        danger
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
