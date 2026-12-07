import { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCcw, Terminal } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { DlqItem, RunItem } from '../types';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard, StatCard } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer, RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface DlqPageProps {
  canReplay: boolean;
  onOpenLogs: (runId: string) => void;
}

export function DlqPage({ canReplay, onOpenLogs }: DlqPageProps) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [entries, setEntries] = useState<DlqItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inspectItem, setInspectItem] = useState<DlqItem | null>(null);
  const [overrideJson, setOverrideJson] = useState('{\n  "FORCE_SUCCESS": "1"\n}');

  const loadDlq = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<DlqItem[]>('/api/v1/dlq');
      setEntries(data);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load DLQ');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadDlq();
  }, [loadDlq]);

  const openEntries = useMemo(() => entries.filter((e) => !e.replayed), [entries]);
  const replayedEntries = useMemo(() => entries.filter((e) => e.replayed), [entries]);

  const groupedCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of openEntries) {
      map.set(item.errorCode, (map.get(item.errorCode) ?? 0) + 1);
    }
    return Array.from(map.entries());
  }, [openEntries]);

  const handleReplaySingle = async (item: DlqItem, rawOverride?: string) => {
    let envOverrides: Record<string, string> = {};
    if (rawOverride && rawOverride.trim()) {
      try {
        envOverrides = JSON.parse(rawOverride) as Record<string, string>;
      } catch {
        pushToast('error', 'Invalid JSON in env overrides');
        return;
      }
    }
    try {
      const run = await apiRequest<RunItem>(`/api/v1/dlq/${item.id}/replay`, {
        method: 'POST',
        body: { envOverrides },
      });
      pushToast('success', `Replayed ${item.jobName} → ${run.id}`);
      setInspectItem(null);
      onOpenLogs(run.id);
      await loadDlq();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Replay failed');
    }
  };

  const handleBulkReplay = async () => {
    if (selectedIds.length === 0) return;
    try {
      await apiRequest('/api/v1/dlq/replay-bulk', {
        method: 'POST',
        body: { ids: selectedIds },
      });
      pushToast('success', `Bulk replay triggered for ${selectedIds.length} entries`);
      setSelectedIds([]);
      await loadDlq();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Bulk replay failed');
    }
  };

  const columns: DataTableColumn<DlqItem>[] = [
    {
      key: 'select',
      header: '',
      width: '36px',
      render: (d) =>
        !d.replayed && canReplay ? (
          <input
            type="checkbox"
            checked={selectedIds.includes(d.id)}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) =>
              setSelectedIds((prev) =>
                e.target.checked ? [...prev, d.id] : prev.filter((id) => id !== d.id)
              )
            }
            className="accent-[var(--accent-primary)]"
          />
        ) : null,
    },
    {
      key: 'job',
      header: 'Job / Run',
      render: (d) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{d.jobName}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">
            {d.runId} · {formatDateTime(d.createdAt, lang)}
          </div>
        </div>
      ),
    },
    {
      key: 'code',
      header: 'Error Code',
      render: (d) => <span className="font-mono text-xs text-rose-700 dark:text-rose-400">{d.errorCode}</span>,
    },
    {
      key: 'summary',
      header: 'Summary',
      render: (d) => <span className="text-xs text-[var(--text-secondary)]">{d.errorSummary}</span>,
    },
    {
      key: 'state',
      header: t.common.status,
      render: (d) => (
        <span className={`text-xs font-medium ${d.replayed ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
          {d.replayed ? `Replayed (${d.replayedRunId})` : 'Pending Replay'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (d) =>
        canReplay && !d.replayed ? (
          <RowActionMenu
            actions={[
              { label: lang === 'it' ? 'Apri log' : 'Logs', onClick: () => onOpenLogs(d.runId) },
              {
                label: t.dlq.replayOne,
                onClick: () => {
                  setInspectItem(d);
                  setOverrideJson(
                    Object.keys(d.envOverrides).length > 0
                      ? JSON.stringify(d.envOverrides, null, 2)
                      : '{\n  "FORCE_SUCCESS": "1"\n}'
                  );
                },
              },
            ]}
          />
        ) : (
          <div className="inline-flex items-center" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => onOpenLogs(d.runId)}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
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
        title={t.dlq.title}
        subtitle={t.dlq.subtitle}
        actions={
          canReplay &&
          selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => void handleBulkReplay()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {t.dlq.replaySelected} ({selectedIds.length})
            </button>
          )
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard label={t.dlq.openEntries} value={openEntries.length} tone={openEntries.length > 0 ? 'danger' : 'default'} />
        <StatCard label={t.dlq.replayedEntries} value={replayedEntries.length} tone="success" />
        <SectionCard title={t.dlq.groupedByCode}>
          {groupedCounts.length === 0 ? (
            <div className="text-xs text-[var(--text-muted)]">0 open error groups</div>
          ) : (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono">
              {groupedCounts.map(([code, count]) => (
                <span key={code} className="text-[var(--text-primary)] tabular-nums">
                  <span className="text-rose-600 dark:text-rose-400">{code}</span>: {count}
                </span>
              ))}
            </div>
          )}
        </SectionCard>
      </div>

      <SectionCard noPadding>
        <DataTable
          columns={columns}
          rows={entries}
          rowKey={(d) => d.id}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(d) => {
            setInspectItem(d);
            setOverrideJson(
              Object.keys(d.envOverrides).length > 0
                ? JSON.stringify(d.envOverrides, null, 2)
                : '{\n  "FORCE_SUCCESS": "1"\n}'
            );
          }}
        />
      </SectionCard>

      <RightDrawer
        open={Boolean(inspectItem)}
        onClose={() => setInspectItem(null)}
        title={inspectItem ? `${t.dlq.replayOne}: ${inspectItem.jobName}` : ''}
        subtitle={inspectItem ? `${inspectItem.id} · ${inspectItem.errorCode}` : undefined}
        footer={
          inspectItem && canReplay ? (
            <>
              <button
                type="button"
                onClick={() => setInspectItem(null)}
                className="px-3.5 py-2 text-xs rounded-md border border-[var(--border-default)] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                onClick={() => void handleReplaySingle(inspectItem, overrideJson)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.dlq.replayOne}
              </button>
            </>
          ) : undefined
        }
      >
        {inspectItem && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'DLQ ID', value: inspectItem.id, mono: true },
                { label: 'Failed Run ID', value: inspectItem.runId, mono: true },
                { label: 'Error Code', value: inspectItem.errorCode, mono: true },
                { label: 'Exit Code', value: inspectItem.exitCode ?? '—', mono: true },
                { label: 'Error Summary', value: inspectItem.errorSummary },
                { label: 'Recorded At', value: formatDateTime(inspectItem.createdAt, lang), mono: true },
              ]}
            />
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {t.dlq.envOverrideLabel}
              </label>
              <textarea
                rows={6}
                value={overrideJson}
                onChange={(e) => setOverrideJson(e.target.value)}
                spellCheck={false}
                className="w-full p-3 font-mono text-xs rounded-md border border-[var(--border-default)] bg-[#0f141a] text-slate-100 focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>
          </div>
        )}
      </RightDrawer>
    </div>
  );
}
