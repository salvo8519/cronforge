import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Lock, ShieldCheck } from 'lucide-react';
import { apiRequest, apiRequestWithMeta } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { AuditItem, AuditMerkleIntegrityReport } from '../types';
import { DataTable, FilterBar, TablePagination, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface ChainVerification {
  valid: boolean;
  totalRecords: number;
  headHash: string;
  brokenAtId: number | null;
  reason: string | null;
  verifiedAt: string;
  merkle?: AuditMerkleIntegrityReport | null;
}

export function AuditLogPage() {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [logs, setLogs] = useState<AuditItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [verification, setVerification] = useState<ChainVerification | null>(null);
  const [sealing, setSealing] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [resourceFilter, setResourceFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [inspectRow, setInspectRow] = useState<AuditItem | null>(null);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedSearch(search.trim()), 220);
    return () => clearTimeout(handle);
  }, [search]);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (resourceFilter !== 'all') qs.set('resourceType', resourceFilter);
      if (debouncedSearch) qs.set('q', debouncedSearch);

      const { data, meta } = await apiRequestWithMeta<AuditItem[]>(`/api/v1/audit?${qs.toString()}`);
      setLogs(data);
      setTotal(typeof meta?.total === 'number' ? meta.total : data.length);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load audit log');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, resourceFilter, debouncedSearch, pushToast]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleVerifyChain = async () => {
    try {
      const res = await apiRequest<ChainVerification>('/api/v1/audit/verify');
      setVerification(res);
      pushToast(res.valid ? 'success' : 'error', res.valid ? t.audit.chainValid : t.audit.chainBroken);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Verification failed');
    }
  };

  const handleSealMerkle = async () => {
    setSealing(true);
    try {
      const res = await apiRequest<{
        sealedBatch: { id: string; leafCount: number; merkleRoot: string } | null;
        integrity: AuditMerkleIntegrityReport;
      }>('/api/v1/audit/merkle/seal', { method: 'POST' });
      pushToast(
        'success',
        res.sealedBatch
          ? lang === 'it'
            ? `Merkle Batch ${res.sealedBatch.id} sigillato (${res.sealedBatch.leafCount} record)`
            : `Sealed Merkle Batch ${res.sealedBatch.id} (${res.sealedBatch.leafCount} records)`
          : lang === 'it'
            ? 'Nessun nuovo record da sigillare'
            : 'No unsealed audit records pending'
      );
      await handleVerifyChain();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Merkle seal failed');
    } finally {
      setSealing(false);
    }
  };

  const columns: DataTableColumn<AuditItem>[] = [
    {
      key: 'id',
      header: '#',
      width: '56px',
      render: (a) => <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">{a.id}</span>,
    },
    {
      key: 'ts',
      header: 'Timestamp',
      render: (a) => <span className="font-mono text-xs tabular-nums">{formatDateTime(a.ts, lang)}</span>,
    },
    {
      key: 'actor',
      header: 'Actor',
      render: (a) => <span className="font-mono text-xs text-[var(--text-primary)]">{a.actorEmail}</span>,
    },
    {
      key: 'action',
      header: 'Action',
      render: (a) => <span className="font-mono text-xs font-medium text-[var(--accent-primary)]">{a.action}</span>,
    },
    {
      key: 'resource',
      header: 'Resource',
      render: (a) => (
        <span className="font-mono text-xs text-[var(--text-secondary)]">
          {a.resourceType} / {a.resourceId}
        </span>
      ),
    },
    {
      key: 'hash',
      header: 'SHA-256 Record Hash',
      align: 'right',
      render: (a) => <span className="font-mono text-[11px] text-[var(--text-muted)]">{a.recordHash.slice(0, 16)}…</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.audit.title}
        subtitle={t.audit.subtitle}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={sealing}
              onClick={() => void handleSealMerkle()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Sigilla Merkle Batch' : 'Seal Merkle Batch'}
            </button>
            <button
              type="button"
              onClick={() => void handleVerifyChain()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {t.audit.verifyChain}
            </button>
          </div>
        }
      />

      {verification && (
        <div
          className={`rounded-lg border px-4 py-3 flex items-start gap-2.5 text-xs ${
            verification.valid
              ? 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
              : 'border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
          }`}
        >
          {verification.valid ? (
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <div className="space-y-0.5 font-mono">
            <div className="font-sans font-semibold">
              {verification.valid ? t.audit.chainValid : `${t.audit.chainBroken} (#${verification.brokenAtId ?? verification.merkle?.brokenAuditId ?? '?'})`}
            </div>
            <div className="text-[11px] tabular-nums">
              Records verified: {verification.totalRecords.toLocaleString()} · Head: {verification.headHash.slice(0, 24)}…
            </div>
            {verification.merkle && (
              <div className="text-[11px] tabular-nums">
                Merkle Batches: {verification.merkle.totalMerkleBatches} ({verification.merkle.sealedRecords} sealed /{' '}
                {verification.merkle.unsealedCount} pending) · Root:{' '}
                {verification.merkle.latestRoot.slice(0, 24)}…
              </div>
            )}
          </div>
        </div>
      )}

      <SectionCard noPadding>
        <FilterBar
          searchValue={search}
          onSearchChange={(v) => {
            setSearch(v);
            setPage(1);
          }}
          searchPlaceholder={t.audit.actorFilter}
        >
          <select
            value={resourceFilter}
            onChange={(e) => {
              setResourceFilter(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            <option value="all">Resource: {t.common.all}</option>
            <option value="job">job</option>
            <option value="job_run">job_run</option>
            <option value="secret">secret</option>
            <option value="webhook">webhook</option>
            <option value="storage">storage</option>
            <option value="kms_key">kms_key</option>
            <option value="user">user</option>
            <option value="api_key">api_key</option>
            <option value="session">session</option>
          </select>
        </FilterBar>
        <DataTable
          columns={columns}
          rows={logs}
          rowKey={(a) => String(a.id)}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(a) => setInspectRow(a)}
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

      <RightDrawer
        open={Boolean(inspectRow)}
        onClose={() => setInspectRow(null)}
        title={inspectRow ? `Audit Record #${inspectRow.id}` : ''}
        subtitle={inspectRow?.action}
      >
        {inspectRow && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'Timestamp', value: inspectRow.ts, mono: true },
                { label: 'Actor', value: inspectRow.actorEmail, mono: true },
                { label: 'Resource', value: `${inspectRow.resourceType}/${inspectRow.resourceId}`, mono: true },
                { label: 'IP Address', value: inspectRow.ipAddress, mono: true },
                { label: 'Previous Hash (prev_hash)', value: inspectRow.prevHash, mono: true },
                { label: 'Record Hash (record_hash)', value: inspectRow.recordHash, mono: true },
              ]}
            />
            <div>
              <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">Canonical Details JSON</div>
              <pre className="p-3 rounded-md bg-[#0f141a] text-slate-200 font-mono text-xs overflow-x-auto">
                {JSON.stringify(inspectRow.details, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </RightDrawer>
    </div>
  );
}
