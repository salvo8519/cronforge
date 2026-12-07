import { useCallback, useEffect, useState } from 'react';
import { HardDrive, RefreshCw, Terminal } from 'lucide-react';
import { apiRequest, apiRequestWithMeta } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { RunItem } from '../types';
import { DataTable, FilterBar, TablePagination, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard } from '../components/ui/PageHeader';
import { RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime, formatDuration, StatusLabel } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface RunsPageProps {
  canKill: boolean;
  onOpenLogs: (runId: string) => void;
  refreshTick: number;
}

export function RunsPage({ canKill, onOpenLogs, refreshTick }: RunsPageProps) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedSearch(search.trim()), 220);
    return () => clearTimeout(handle);
  }, [search]);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (debouncedSearch) qs.set('q', debouncedSearch);

      const { data, meta } = await apiRequestWithMeta<RunItem[]>(`/api/v1/runs?${qs.toString()}`);
      setRuns(data);
      setTotal(typeof meta?.total === 'number' ? meta.total : data.length);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load runs');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, debouncedSearch, pushToast]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns, refreshTick]);

  const handleKill = async (run: RunItem) => {
    try {
      await apiRequest(`/api/v1/runs/${run.id}/kill`, { method: 'POST' });
      pushToast('info', `${t.runs.killProcess}: ${run.id}`);
      void loadRuns();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Kill failed');
    }
  };

  const columns: DataTableColumn<RunItem>[] = [
    {
      key: 'runId',
      header: 'Run ID / Job',
      render: (r) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{r.jobName || r.jobId}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
            <span>
              {r.id} · v{r.version}
              {r.dryRun ? ' · DRY-RUN' : ''}
            </span>
            {r.logStorageBackend === 'garage' && (
              <span
                className="inline-flex items-center gap-0.5 text-[var(--accent-primary)]"
                title={lang === 'it' ? 'Log archiviato su Garage S3' : 'Logs archived in Garage S3'}
              >
                <HardDrive className="w-3 h-3" />
                S3
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'trigger',
      header: 'Trigger',
      render: (r) => <span className="font-mono text-xs text-[var(--text-secondary)]">{r.trigger}</span>,
    },
    {
      key: 'status',
      header: t.common.status,
      render: (r) => <StatusLabel status={r.status} />,
    },
    {
      key: 'exitCode',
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
      key: 'worker',
      header: 'Engine / Worker',
      render: (r) => (
        <div className="font-mono text-xs">
          <div className="text-[var(--text-secondary)]">
            {r.worker}
            <span className="text-[var(--text-muted)]"> · {r.executionMode}</span>
          </div>
          {r.fallbackReason && (
            <div
              className="text-[11px] text-amber-700 dark:text-amber-400 truncate max-w-[240px]"
              title={r.fallbackReason}
            >
              fallback locale (Docker N/D)
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'started',
      header: 'Started',
      align: 'right',
      render: (r) => <span className="font-mono text-xs tabular-nums">{formatDateTime(r.startedAt, lang)}</span>,
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (r) =>
        canKill && (r.status === 'RUNNING' || r.status === 'QUEUED') ? (
          <RowActionMenu
            actions={[
              { label: lang === 'it' ? 'Apri log' : 'Logs', onClick: () => onOpenLogs(r.id) },
              { label: lang === 'it' ? 'Interrompi' : 'Kill', onClick: () => void handleKill(r), danger: true },
            ]}
          />
        ) : (
          <div className="inline-flex items-center" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => onOpenLogs(r.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[var(--border-default)] text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer whitespace-nowrap"
            >
              <Terminal className="w-3 h-3" />
              Logs
            </button>
          </div>
        ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.runs.title}
        subtitle={t.runs.subtitle}
        actions={
          <button
            type="button"
            onClick={() => void loadRuns()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t.common.refresh}
          </button>
        }
      />

      <SectionCard noPadding>
        <FilterBar
          searchValue={search}
          onSearchChange={(v) => {
            setSearch(v);
            setPage(1);
          }}
          searchPlaceholder={t.common.search}
        >
          <div className="flex items-center gap-1 bg-[var(--bg-subtle)] p-0.5 rounded-md flex-wrap">
            {['ALL', 'RUNNING', 'SUCCESS', 'FAILED', 'TIMEOUT', 'KILLED'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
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
        </FilterBar>

        <DataTable
          columns={columns}
          rows={runs}
          rowKey={(r) => r.id}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(r) => onOpenLogs(r.id)}
        />
        <TablePagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          pageSizeOptions={[20, 50, 100]}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      </SectionCard>
    </div>
  );
}
