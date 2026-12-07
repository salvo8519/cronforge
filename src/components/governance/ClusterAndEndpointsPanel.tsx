import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  Database,
  KeyRound,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  AppliedMigrationItem,
  ClusterHaStatus,
  MigrationStatusReport,
  SecurityEndpointsStatus,
  TelemetryConfig,
  TraceSpanItem,
} from '../../types';
import { DataTable, type DataTableColumn } from '../ui/DataTable';
import { GarageStoragePanel, JetStreamTopologyPanel } from '../HighScalePanels';
import { SectionCard } from '../ui/PageHeader';
import { ConfirmModal } from '../ui/RightDrawer';
import { formatDateTime } from '../ui/StatusText';
import { useToast } from '../ui/ToastContext';

export function ClusterAndEndpointsPanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [cluster, setCluster] = useState<ClusterHaStatus | null>(null);
  const [endpoints, setEndpoints] = useState<SecurityEndpointsStatus | null>(null);
  const [rawTokenOnce, setRawTokenOnce] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [savingEndpoints, setSavingEndpoints] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [c, e] = await Promise.all([
        apiRequest<ClusterHaStatus>('/api/v1/security/cluster'),
        apiRequest<SecurityEndpointsStatus>('/api/v1/security/endpoints'),
      ]);
      setCluster(c);
      setEndpoints(e);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load cluster & endpoint settings');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleReapLeases = async () => {
    setSweeping(true);
    try {
      const res = await apiRequest<{ reaped: number; sweptAt: string }>('/api/v1/security/sre/reap-leases', {
        method: 'POST',
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Lease Watchdog completato: ${res.reaped} job orfani recuperati`
          : `Lease Watchdog complete: ${res.reaped} orphaned run(s) recovered`
      );
      await loadAll();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Watchdog sweep failed');
    } finally {
      setSweeping(false);
    }
  };

  const handleSaveEndpoints = async (rotateMetricsToken = false) => {
    if (!endpoints) return;
    setSavingEndpoints(true);
    try {
      const updated = await apiRequest<SecurityEndpointsStatus>('/api/v1/security/endpoints', {
        method: 'PUT',
        body: {
          protectMetrics: endpoints.protectMetrics,
          protectApiDocs: endpoints.protectApiDocs,
          allowLocalhostMetricsWithoutToken: endpoints.allowLocalhostMetricsWithoutToken,
          rotateMetricsToken,
        },
      });
      setEndpoints(updated);
      if (updated.rawMetricsTokenOnce) {
        setRawTokenOnce(updated.rawMetricsTokenOnce);
      }
      pushToast(
        'success',
        rotateMetricsToken
          ? lang === 'it'
            ? 'Nuovo token Prometheus generato'
            : 'New Prometheus metrics token generated'
          : lang === 'it'
            ? 'Protezione endpoint aggiornata'
            : 'Endpoint protection updated'
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingEndpoints(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title={lang === 'it' ? 'Cluster HA, Leader Election & PostgreSQL Bridge' : 'Cluster HA, Leader Election & PostgreSQL Bridge'}
        description={
          lang === 'it'
            ? 'Stato in tempo reale del coordinatore multi-nodo, del lease dello scheduler e della connessione PostgreSQL operativa (DATABASE_URL).'
            : 'Real-time status of multi-node scheduler leader election, lease coordination, and operational PostgreSQL adapter (DATABASE_URL).'
        }
        headerRight={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Aggiorna' : 'Refresh'}
            </button>
            {canWrite && (
              <button
                type="button"
                disabled={sweeping}
                onClick={() => void handleReapLeases()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <Activity className={`w-3.5 h-3.5 ${sweeping ? 'animate-spin' : ''}`} />
                {lang === 'it' ? 'Esegui Lease Watchdog' : 'Run Lease Watchdog'}
              </button>
            )}
          </div>
        }
      >
        {cluster ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5" />
                Database Dialect
              </div>
              <div className="mt-1 font-mono font-semibold text-[var(--text-primary)] uppercase">
                {cluster.activeDialect}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                PG:{' '}
                {cluster.postgres.configured
                  ? cluster.postgres.connected
                    ? `Online (${cluster.postgres.serverVersion ?? 'pg'})`
                    : `Error (${cluster.postgres.error ?? 'unreachable'})`
                  : 'Standby (SQLite WAL)'}
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Scheduler Leader Role</div>
              <div
                className={`mt-1 font-mono font-semibold ${
                  cluster.leaderElection.isLeader
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {cluster.leaderElection.isLeader ? 'ACTIVE LEADER' : 'FOLLOWER STANDBY'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] truncate">
                node: {cluster.leaderElection.nodeId}
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Lease Holder & Backend</div>
              <div className="mt-1 font-mono text-[var(--text-primary)] truncate">
                {cluster.leaderElection.holderId ?? '—'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {cluster.leaderElection.dialect} · exp {formatDateTime(cluster.leaderElection.expiresAt, lang)}
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Active Concurrency Locks</div>
              <div className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)] tabular-nums">
                {cluster.activeLocalLocks}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {lang === 'it' ? 'Job in esecuzione locale' : 'Active local job locks'}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-[var(--text-muted)]">Loading cluster telemetry...</div>
        )}
      </SectionCard>

      <SectionCard
        title={lang === 'it' ? 'Protezione Endpoint Operativi (/metrics & /api/docs)' : 'Operational Endpoint Hardening (/metrics & /api/docs)'}
        description={
          lang === 'it'
            ? 'Richiedi autenticazione Bearer dedicata per lo scrape Prometheus (/metrics) e proteggi la documentazione OpenAPI (/api/docs).'
            : 'Enforce dedicated Bearer token authentication for Prometheus scraping (/metrics) and protect OpenAPI documentation (/api/docs).'
        }
      >
        {endpoints && (
          <div className="space-y-4 max-w-2xl">
            <div className="space-y-2.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={endpoints.protectMetrics}
                  onChange={(e) => setEndpoints({ ...endpoints, protectMetrics: e.target.checked })}
                  className="accent-[var(--accent-primary)]"
                />
                <span className="font-medium">
                  {lang === 'it'
                    ? 'Proteggi /metrics con Bearer Token dedicato (cf_metrics_...)'
                    : 'Protect /metrics with dedicated Bearer Token (cf_metrics_...)'}
                </span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={endpoints.allowLocalhostMetricsWithoutToken}
                  onChange={(e) =>
                    setEndpoints({ ...endpoints, allowLocalhostMetricsWithoutToken: e.target.checked })
                  }
                  className="accent-[var(--accent-primary)]"
                />
                <span>
                  {lang === 'it'
                    ? 'Consenti scrape /metrics da 127.0.0.1 / ::1 senza token (sidecar locale)'
                    : 'Allow /metrics scraping from 127.0.0.1 / ::1 without token (local sidecar)'}
                </span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={endpoints.protectApiDocs}
                  onChange={(e) => setEndpoints({ ...endpoints, protectApiDocs: e.target.checked })}
                  className="accent-[var(--accent-primary)]"
                />
                <span className="font-medium">
                  {lang === 'it'
                    ? 'Richiedi sessione o API Key autenticata per /api/docs e /api/v1/openapi.json'
                    : 'Require authenticated session or API Key for /api/docs and /api/v1/openapi.json'}
                </span>
              </label>
            </div>

            {endpoints.metricsTokenConfigured && (
              <div className="text-xs font-mono text-[var(--text-muted)]">
                Active metrics token prefix: <span className="text-[var(--text-primary)]">{endpoints.metricsTokenPrefix}…</span>
              </div>
            )}

            {rawTokenOnce && (
              <div className="p-3 rounded-md border border-emerald-500/40 bg-emerald-500/10 space-y-1.5">
                <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  {lang === 'it'
                    ? 'Token Prometheus (mostrato una sola volta — copialo ora):'
                    : 'Prometheus Bearer Token (shown once — copy now):'}
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-xs font-mono px-2.5 py-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-default)] break-all">
                    {rawTokenOnce}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(rawTokenOnce);
                      pushToast('success', lang === 'it' ? 'Copiato' : 'Copied');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-[var(--border-default)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {lang === 'it' ? 'Copia' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            {canWrite && (
              <div className="flex items-center gap-2 pt-1 flex-wrap">
                <button
                  type="button"
                  disabled={savingEndpoints}
                  onClick={() => void handleSaveEndpoints(false)}
                  className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
                >
                  {lang === 'it' ? 'Salva Protezione' : 'Save Protection'}
                </button>
                <button
                  type="button"
                  disabled={savingEndpoints}
                  onClick={() => void handleSaveEndpoints(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {lang === 'it' ? 'Genera / Ruota Token Metrics' : 'Rotate Metrics Token'}
                </button>
              </div>
            )}
          </div>
        )}
      </SectionCard>

      <GarageStoragePanel canWrite={canWrite} lang={lang} />
      <JetStreamTopologyPanel canWrite={canWrite} lang={lang} />
      <SchemaMigrationsPanel canWrite={canWrite} lang={lang} />
      <OpenTelemetryPanel canWrite={canWrite} lang={lang} />
    </div>
  );
}

function SchemaMigrationsPanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [status, setStatus] = useState<MigrationStatusReport | null>(null);
  const [modelsCount, setModelsCount] = useState(0);
  const [repoInfo, setRepoInfo] = useState<{ dialect: string; connected: boolean; schemaVersion: number } | null>(null);
  const [verifyResult, setVerifyResult] = useState<{
    valid: boolean;
    modelChecks: Array<{ model: string; valid: boolean; error: string | null }>;
    issues: string[];
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadMigrations = useCallback(async () => {
    try {
      const res = await apiRequest<{
        status: MigrationStatusReport;
        repository: { dialect: string; connected: boolean; schemaVersion: number };
        registeredModels: string[];
      }>('/api/v1/security/migrations');
      setStatus(res.status);
      setRepoInfo(res.repository);
      setModelsCount(res.registeredModels.length);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load migrations');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadMigrations();
  }, [loadMigrations]);

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await apiRequest<{
        valid: boolean;
        schemaIntegrity: {
          valid: boolean;
          driftedVersions?: Array<{ version: number; name: string }>;
          missingCoreTables?: string[];
        };
        modelChecks: Array<{ model: string; valid: boolean; error: string | null }>;
      }>('/api/v1/security/migrations/verify', { method: 'POST' });
      const driftIssues = (res.schemaIntegrity.driftedVersions ?? []).map(
        (d) => `Checksum drift on migration v${d.version} (${d.name})`
      );
      const missingIssues = (res.schemaIntegrity.missingCoreTables ?? []).map(
        (t) => `Missing core table: ${t}`
      );
      setVerifyResult({
        valid: res.valid,
        modelChecks: res.modelChecks,
        issues: [...driftIssues, ...missingIssues],
      });
      pushToast(
        res.valid ? 'success' : 'error',
        res.valid
          ? lang === 'it'
            ? 'Integrità schema SHA-256 e modelli Zod verificati (OK)'
            : 'Schema SHA-256 integrity and Zod models verified (OK)'
          : lang === 'it'
            ? 'Rilevato drift nello schema o nei modelli dati'
            : 'Schema drift or data model validation error detected'
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleRollback = async () => {
    setBusy(true);
    setConfirmRollback(false);
    try {
      const res = await apiRequest<{ rolledBackVersion: number; rolledBackName: string }>('/api/v1/security/migrations/rollback', {
        method: 'POST',
        body: { confirm: true },
      });
      pushToast(
        'info',
        lang === 'it'
          ? `Rollback completato: v${res.rolledBackVersion} (${res.rolledBackName})`
          : `Rolled back migration v${res.rolledBackVersion} (${res.rolledBackName})`
      );
      await loadMigrations();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Rollback failed');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyPending = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ appliedVersions: number[] }>('/api/v1/security/migrations/apply', {
        method: 'POST',
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Applicate ${res.appliedVersions.length} migrazioni pendenti`
          : `Applied ${res.appliedVersions.length} pending migration(s)`
      );
      await loadMigrations();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Apply failed');
    } finally {
      setBusy(false);
    }
  };

  const cols: DataTableColumn<AppliedMigrationItem>[] = [
    {
      key: 'ver',
      header: 'Version',
      render: (m) => <span className="font-mono text-xs font-semibold tabular-nums">v{m.version}</span>,
    },
    {
      key: 'name',
      header: 'Migration',
      render: (m) => (
        <div className="font-mono text-xs">
          <div className="text-[var(--text-primary)]">{m.name}</div>
          <div className="text-[11px] text-[var(--text-muted)]">{m.dialect}</div>
        </div>
      ),
    },
    {
      key: 'sha',
      header: 'SHA-256 Checksum',
      render: (m) => <span className="font-mono text-[11px] text-[var(--text-secondary)]">{m.checksumSha256.slice(0, 24)}…</span>,
    },
    {
      key: 'ms',
      header: 'Exec',
      align: 'right',
      render: (m) => <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">{m.executionMs}ms</span>,
    },
    {
      key: 'at',
      header: 'Applied At',
      align: 'right',
      render: (m) => <span className="font-mono text-xs tabular-nums">{formatDateTime(m.appliedAt, lang)}</span>,
    },
  ];

  return (
    <SectionCard
      title={lang === 'it' ? 'Migrazioni Schema Database & Registro Modelli Zod' : 'Database Schema Migrations & Zod Model Registry'}
      description={
        lang === 'it'
          ? 'Gestore migrazioni versionato SQLite/PostgreSQL con verifica checksum SHA-256 anti-drift, rollback controllato e validazione stretta di tutti i data model.'
          : 'Versioned SQLite/PostgreSQL migration engine with SHA-256 tamper/drift detection, controlled rollback, and strict Zod validation across domain models.'
      }
      headerRight={
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={verifying}
            onClick={() => void handleVerify()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {lang === 'it' ? 'Verifica Integrità' : 'Verify Integrity'}
          </button>
          {canWrite && status && status.pendingCount > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApplyPending()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer disabled:opacity-50"
            >
              {lang === 'it' ? `Applica Pendenti (${status.pendingCount})` : `Apply Pending (${status.pendingCount})`}
            </button>
          )}
          {canWrite && status && status.currentVersion > 1 && status.dialect === 'sqlite' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmRollback(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {lang === 'it' ? `Rollback v${status.currentVersion}` : `Rollback v${status.currentVersion}`}
            </button>
          )}
        </div>
      }
    >
      {status && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Schema Version</div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                v{status.currentVersion} / v{status.latestVersion}
              </div>
            </div>
            <div className="p-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Repository Health</div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {repoInfo ? `${repoInfo.dialect.toUpperCase()} · ${repoInfo.connected ? 'CONNECTED' : 'OFFLINE'}` : status.dialect.toUpperCase()}
              </div>
            </div>
            <div className="p-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Registered Zod Models</div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                {modelsCount} schemas
              </div>
            </div>
            <div className="p-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Checksum Integrity</div>
              <div
                className={`mt-0.5 font-mono font-semibold ${
                  status.integrityOk ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {status.integrityOk ? 'VERIFIED (SHA-256)' : `DRIFT (${status.driftDetails.length})`}
              </div>
            </div>
          </div>

          {verifyResult && (
            <div
              className={`px-3 py-2 rounded-md border font-mono text-[11px] ${
                verifyResult.valid
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300'
              }`}
            >
              {verifyResult.valid
                ? `Integrity verified · ${verifyResult.modelChecks.length}/${verifyResult.modelChecks.length} persisted settings pass Zod schema validation`
                : `Drift/Validation issues: ${[
                    ...verifyResult.issues,
                    ...verifyResult.modelChecks.filter((m) => !m.valid).map((m) => `${m.model}: ${m.error}`),
                  ].join(' | ')}`}
            </div>
          )}

          <DataTable columns={cols} rows={status.applied} rowKey={(m) => `${m.dialect}-${m.version}`} emptyMessage="—" />
        </div>
      )}

      <ConfirmModal
        open={confirmRollback}
        title={lang === 'it' ? 'Conferma Rollback Migrazione Schema' : 'Confirm Schema Migration Rollback'}
        description={
          status
            ? lang === 'it'
              ? `Vuoi eseguire il rollback controllato della migrazione v${status.currentVersion}? Potrai riapplicarla in qualsiasi momento tramite "Applica Pendenti".`
              : `Roll back schema migration v${status.currentVersion}? You can re-apply it at any time via "Apply Pending".`
            : ''
        }
        confirmLabel={lang === 'it' ? 'Esegui Rollback' : 'Run Rollback'}
        cancelLabel={lang === 'it' ? 'Annulla' : 'Cancel'}
        danger
        onConfirm={() => void handleRollback()}
        onCancel={() => setConfirmRollback(false)}
      />
    </SectionCard>
  );
}

function OpenTelemetryPanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [config, setConfig] = useState<TelemetryConfig | null>(null);
  const [spans, setSpans] = useState<TraceSpanItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const loadTelemetry = useCallback(async () => {
    try {
      const res = await apiRequest<{ config: TelemetryConfig; recentSpans: TraceSpanItem[] }>('/api/v1/security/telemetry');
      setConfig(res.config);
      setSpans(res.recentSpans);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load telemetry');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadTelemetry();
  }, [loadTelemetry]);

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const updated = await apiRequest<{ config: TelemetryConfig; recentSpans: TraceSpanItem[] }>(
        '/api/v1/security/telemetry',
        {
          method: 'PUT',
          body: config,
        }
      );
      setConfig(updated.config);
      if (Array.isArray(updated.recentSpans)) {
        setSpans(updated.recentSpans);
      }
      pushToast('success', lang === 'it' ? 'Configurazione OpenTelemetry salvata' : 'OpenTelemetry configuration saved');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleTestSpan = async () => {
    setTesting(true);
    try {
      const res = await apiRequest<{ ok: boolean; traceId: string; spanId: string; exported: boolean; message: string }>(
        '/api/v1/security/telemetry/test',
        { method: 'POST' }
      );
      pushToast(res.ok ? 'success' : 'info', `${res.message} (${res.traceId.slice(0, 12)}…)`);
      await loadTelemetry();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Test span failed');
    } finally {
      setTesting(false);
    }
  };

  const spanCols: DataTableColumn<TraceSpanItem>[] = [
    {
      key: 'trace',
      header: 'W3C Trace / Span',
      render: (s) => (
        <div className="font-mono text-[11px]">
          <div className="text-[var(--text-primary)]">{s.traceId.slice(0, 16)}…</div>
          <div className="text-[var(--text-muted)]">span: {s.spanId}</div>
        </div>
      ),
    },
    {
      key: 'name',
      header: 'Operation',
      render: (s) => (
        <div className="font-mono text-xs">
          <span className="text-[var(--text-primary)]">{s.name}</span>
          <span className="ml-2 text-[10px] text-[var(--text-muted)]">{s.kind}</span>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (s) => (
        <span
          className={`font-mono text-xs font-medium ${
            s.status === 'OK' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {s.status}
        </span>
      ),
    },
    {
      key: 'dur',
      header: 'Duration',
      align: 'right',
      render: (s) => <span className="font-mono text-xs tabular-nums">{s.durationMs}ms</span>,
    },
    {
      key: 'ts',
      header: 'Started',
      align: 'right',
      render: (s) => <span className="font-mono text-xs tabular-nums">{formatDateTime(s.startedAt, lang)}</span>,
    },
  ];

  return (
    <SectionCard
      title={lang === 'it' ? 'OpenTelemetry W3C Distributed Tracing (OTLP/HTTP)' : 'OpenTelemetry W3C Distributed Tracing (OTLP/HTTP)'}
      description={
        lang === 'it'
          ? 'Propaga automaticamente l’header W3C traceparent da API → Job → Connettori Nativi → Agent Remoti con esportazione OTLP JSON verso Jaeger/Tempo/Grafana.'
          : 'Propagates W3C traceparent end-to-end across API → Jobs → Native Connectors → Remote Agents with OTLP/HTTP JSON export to Jaeger/Tempo/Grafana.'
      }
      headerRight={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadTelemetry()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {lang === 'it' ? 'Aggiorna' : 'Refresh'}
          </button>
          {canWrite && (
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTestSpan()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
            >
              <Radio className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              {lang === 'it' ? 'Invia Span di Test' : 'Emit Test Span'}
            </button>
          )}
        </div>
      }
    >
      {config && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs max-w-4xl">
            <div>
              <label className="block text-[var(--text-secondary)] mb-1">Service Name</label>
              <input
                type="text"
                value={config.serviceName}
                onChange={(e) => setConfig({ ...config, serviceName: e.target.value })}
                className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
            </div>
            <div>
              <label className="block text-[var(--text-secondary)] mb-1">OTLP/HTTP Endpoint (v1/traces)</label>
              <input
                type="url"
                value={config.otlpEndpoint}
                onChange={(e) => setConfig({ ...config, otlpEndpoint: e.target.value })}
                placeholder="https://otel-collector.internal:4318/v1/traces"
                className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
            </div>
            <div>
              <label className="block text-[var(--text-secondary)] mb-1">Sample Rate (0.0 – 1.0)</label>
              <input
                type="number"
                min={0}
                max={1}
                step={0.1}
                value={config.sampleRate}
                onChange={(e) => setConfig({ ...config, sampleRate: Number(e.target.value) })}
                className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between flex-wrap gap-3 max-w-4xl">
            <div className="flex items-center gap-5 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                  className="accent-[var(--accent-primary)]"
                />
                {lang === 'it' ? 'Abilita Export OTLP' : 'Enable OTLP Export'}
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={config.propagateTraceContext}
                  onChange={(e) => setConfig({ ...config, propagateTraceContext: e.target.checked })}
                  className="accent-[var(--accent-primary)]"
                />
                {lang === 'it' ? 'Propaga W3C traceparent' : 'Propagate W3C traceparent'}
              </label>
            </div>
            {canWrite && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="px-4 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
              >
                {lang === 'it' ? 'Salva Tracing' : 'Save Tracing'}
              </button>
            )}
          </div>

          <DataTable
            columns={spanCols}
            rows={spans.slice(0, 12)}
            rowKey={(s) => `${s.traceId}-${s.spanId}`}
            emptyMessage={lang === 'it' ? 'Nessuno span registrato.' : 'No trace spans recorded yet.'}
          />
        </div>
      )}
    </SectionCard>
  );
}
