import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, HardDrive, Network, RefreshCw, Server, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  GarageStorageStatusResponse,
  GarageStorageTestResult,
  JetStreamStatusReport,
  JetStreamStreamInfo,
} from '../types';
import { DataTable, type DataTableColumn } from './ui/DataTable';
import { SectionCard } from './ui/PageHeader';
import { useToast } from './ui/ToastContext';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function GarageStoragePanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [status, setStatus] = useState<GarageStorageStatusResponse | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [endpoint, setEndpoint] = useState('');
  const [region, setRegion] = useState('garage');
  const [bucket, setBucket] = useState('cronforge-logs');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [forcePathStyle, setForcePathStyle] = useState(true);
  const [offloadLineThreshold, setOffloadLineThreshold] = useState(200);
  const [offloadByteThreshold, setOffloadByteThreshold] = useState(65536);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<GarageStorageTestResult | null>(null);

  const loadGarage = useCallback(async () => {
    try {
      const res = await apiRequest<GarageStorageStatusResponse>('/api/v1/security/garage');
      setStatus(res);
      setEnabled(res.config.enabled);
      setEndpoint(res.config.endpoint);
      setRegion(res.config.region || 'garage');
      setBucket(res.config.bucket || 'cronforge-logs');
      setAccessKeyId(res.config.accessKeyId);
      setForcePathStyle(res.config.forcePathStyle);
      setOffloadLineThreshold(res.config.offloadLineThreshold);
      setOffloadByteThreshold(res.config.offloadByteThreshold);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load Garage S3 configuration');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadGarage();
  }, [loadGarage]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await apiRequest<GarageStorageStatusResponse>('/api/v1/security/garage', {
        method: 'PUT',
        body: {
          enabled,
          endpoint: endpoint.trim(),
          region: region.trim() || 'garage',
          bucket: bucket.trim() || 'cronforge-logs',
          accessKeyId: accessKeyId.trim(),
          ...(secretAccessKey.trim() ? { secretAccessKey: secretAccessKey.trim() } : {}),
          forcePathStyle,
          offloadLineThreshold: Number(offloadLineThreshold) || 200,
          offloadByteThreshold: Number(offloadByteThreshold) || 65536,
        },
      });
      setStatus(updated);
      setSecretAccessKey('');
      pushToast(
        'success',
        lang === 'it'
          ? 'Configurazione Garage S3 salvata (chiave cifrata nel KMS)'
          : 'Garage S3 configuration saved (secret key encrypted in KMS)'
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiRequest<GarageStorageTestResult>('/api/v1/security/garage/test', {
        method: 'POST',
      });
      setTestResult(res);
      pushToast(res.ok ? 'success' : 'error', res.message);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Garage probe failed');
    } finally {
      setTesting(false);
    }
  };

  return (
    <SectionCard
      title={lang === 'it' ? 'Deuxfleurs Garage S3 — Offload Log & Batching' : 'Deuxfleurs Garage S3 — Log Offload & Batching'}
      description={
        lang === 'it'
          ? 'Archiviazione S3 path-style (AWS SigV4) per offload gzip dei log massivi ad alto volume con batching asincrono su DB.'
          : 'Path-style S3 object storage (AWS SigV4) for gzipped high-volume run log offload paired with asynchronous DB log batching.'
      }
      headerRight={
        <button
          type="button"
          onClick={() => void loadGarage()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {lang === 'it' ? 'Aggiorna' : 'Refresh'}
        </button>
      }
    >
      {status && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5" />
                Garage S3 Status
              </div>
              <div
                className={`mt-1 font-mono font-semibold ${
                  status.ready ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'
                }`}
              >
                {status.ready ? 'ACTIVE / READY' : status.config.enabled ? 'INCOMPLETE CONFIG' : 'STANDBY (DB ONLY)'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] truncate">
                {status.config.bucket} · {status.config.region}
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Offloaded Runs</div>
              <div className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)] tabular-nums">
                {status.metrics.offloadedRunCount.toLocaleString()}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {formatBytes(status.metrics.offloadedBytesTotal)} gzip
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Log Batcher Flushed</div>
              <div className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)] tabular-nums">
                {status.logBatcher.totalFlushedLines.toLocaleString()}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {status.logBatcher.totalFlushedBatches.toLocaleString()} batches
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Buffer / Backpressure</div>
              <div className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)] tabular-nums">
                {status.logBatcher.pendingBufferLines} pending
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {status.logBatcher.droppedOverflowLines} dropped
              </div>
            </div>
          </div>

          <form onSubmit={(e) => void handleSave(e)} className="space-y-3.5 max-w-3xl text-xs">
            <div className="flex flex-wrap items-center gap-5">
              <label className="flex items-center gap-2 cursor-pointer text-[var(--text-primary)] font-medium">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  disabled={!canWrite}
                  className="accent-[var(--accent-primary)]"
                />
                {lang === 'it' ? 'Abilita offload automatico verso Garage S3' : 'Enable automatic offload to Garage S3'}
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={forcePathStyle}
                  onChange={(e) => setForcePathStyle(e.target.checked)}
                  disabled={!canWrite}
                  className="accent-[var(--accent-primary)]"
                />
                forcePathStyle (consigliato per Deuxfleurs Garage)
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Garage S3 Endpoint URL
                </label>
                <input
                  type="url"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  disabled={!canWrite}
                  placeholder="http://garage:3900"
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  S3 Region
                </label>
                <input
                  type="text"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  disabled={!canWrite}
                  placeholder="garage"
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Bucket
                </label>
                <input
                  type="text"
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                  disabled={!canWrite}
                  placeholder="cronforge-logs"
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Access Key ID
                </label>
                <input
                  type="text"
                  value={accessKeyId}
                  onChange={(e) => setAccessKeyId(e.target.value)}
                  disabled={!canWrite}
                  placeholder="GK..."
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Secret Access Key {status.config.hasSecretKey ? '(KMS encrypted)' : ''}
                </label>
                <input
                  type="password"
                  value={secretAccessKey}
                  onChange={(e) => setSecretAccessKey(e.target.value)}
                  disabled={!canWrite}
                  placeholder={status.config.hasSecretKey ? '•••••••• (unchanged)' : 'Enter secret key'}
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  {lang === 'it' ? 'Soglia offload righe log' : 'Offload line threshold'}
                </label>
                <input
                  type="number"
                  min={20}
                  max={50000}
                  value={offloadLineThreshold}
                  onChange={(e) => setOffloadLineThreshold(Number(e.target.value))}
                  disabled={!canWrite}
                  className="w-full px-2.5 py-1.5 font-mono tabular-nums rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  {lang === 'it' ? 'Soglia offload byte' : 'Offload byte threshold'}
                </label>
                <input
                  type="number"
                  min={4096}
                  max={104857600}
                  value={offloadByteThreshold}
                  onChange={(e) => setOffloadByteThreshold(Number(e.target.value))}
                  disabled={!canWrite}
                  className="w-full px-2.5 py-1.5 font-mono tabular-nums rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            </div>

            {testResult && (
              <div
                className={`p-2.5 rounded-md border flex items-center gap-2 font-mono text-[11px] ${
                  testResult.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300'
                }`}
              >
                {testResult.ok ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <XCircle className="w-3.5 h-3.5 shrink-0" />}
                <span>
                  {testResult.message} ({testResult.latencyMs}ms)
                </span>
              </div>
            )}

            {canWrite && (
              <div className="flex items-center gap-2 pt-1 flex-wrap">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
                >
                  {lang === 'it' ? 'Salva Garage S3' : 'Save Garage S3'}
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void handleTest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  {testing
                    ? lang === 'it'
                      ? 'Test in corso…'
                      : 'Testing…'
                    : lang === 'it'
                      ? 'Test Connessione (PUT/GET/DELETE)'
                      : 'Test Probe (PUT/GET/DELETE)'}
                </button>
              </div>
            )}
          </form>
        </div>
      )}
    </SectionCard>
  );
}

export function JetStreamTopologyPanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [report, setReport] = useState<JetStreamStatusReport | null>(null);
  const [natsUrl, setNatsUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const loadJetStream = useCallback(async () => {
    try {
      const res = await apiRequest<JetStreamStatusReport>('/api/v1/security/jetstream');
      setReport(res);
      if (res.natsUrl && !natsUrl) setNatsUrl(res.natsUrl);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load JetStream status');
    }
  }, [pushToast, natsUrl]);

  useEffect(() => {
    void loadJetStream();
  }, [loadJetStream]);

  const handleEnsureStreams = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<JetStreamStatusReport>('/api/v1/security/jetstream/ensure-streams', {
        method: 'POST',
        body: natsUrl.trim() ? { natsUrl: natsUrl.trim() } : {},
      });
      setReport(res);
      pushToast(
        res.connected ? 'success' : 'info',
        res.connected
          ? lang === 'it'
            ? `NATS JetStream connesso (${res.streams.length} stream garantiti)`
            : `NATS JetStream connected (${res.streams.length} streams ensured)`
          : res.error || (lang === 'it' ? 'NATS non configurato — modalità fallback locale' : 'NATS not configured — local fallback')
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'JetStream operation failed');
    } finally {
      setBusy(false);
    }
  };

  const columns: DataTableColumn<JetStreamStreamInfo>[] = [
    {
      key: 'name',
      header: 'Stream',
      render: (s) => <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">{s.name}</span>,
    },
    {
      key: 'subjects',
      header: 'Subjects',
      render: (s) => <span className="font-mono text-[11px] text-[var(--text-secondary)]">{s.subjects.join(', ')}</span>,
    },
    {
      key: 'messages',
      header: 'Messages',
      align: 'right',
      render: (s) => <span className="font-mono text-xs tabular-nums">{s.messages.toLocaleString()}</span>,
    },
    {
      key: 'bytes',
      header: 'Storage',
      align: 'right',
      render: (s) => <span className="font-mono text-xs tabular-nums">{formatBytes(s.bytes)}</span>,
    },
    {
      key: 'consumers',
      header: 'Consumers',
      align: 'right',
      render: (s) => <span className="font-mono text-xs tabular-nums">{s.consumers}</span>,
    },
  ];

  return (
    <SectionCard
      title={lang === 'it' ? 'NATS JetStream Mesh & Ruoli Processo' : 'NATS JetStream Mesh & Split Process Roles'}
      description={
        lang === 'it'
          ? 'Topologia ad alto volume con processi separati (CRONFORGE_ROLE=api|scheduler|worker) e fan-out SSE cross-pod via NATS JetStream.'
          : 'High-volume control plane topology with split process roles (CRONFORGE_ROLE=api|scheduler|worker) and cross-pod SSE fan-out over NATS JetStream.'
      }
      headerRight={
        <button
          type="button"
          onClick={() => void loadJetStream()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {lang === 'it' ? 'Aggiorna' : 'Refresh'}
        </button>
      }
    >
      {report && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5" />
                Active Process Role
              </div>
              <div className="mt-1 font-mono font-semibold text-[var(--text-primary)] uppercase">
                CRONFORGE_ROLE={report.role}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {report.role === 'all'
                  ? 'Unified API + Scheduler + Worker'
                  : report.role === 'api'
                    ? 'Stateless API & SSE Edge Pod'
                    : 'Dedicated Scheduler / Dispatch Pod'}
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1.5">
                <Network className="w-3.5 h-3.5" />
                JetStream Mesh
              </div>
              <div
                className={`mt-1 font-mono font-semibold ${
                  report.connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-secondary)]'
                }`}
              >
                {report.connected ? 'CONNECTED' : 'LOCAL FALLBACK'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] truncate">
                {report.natsUrl || 'NATS_URL not set'}
              </div>
            </div>

            <div className="p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)]">Cross-Pod Fan-Out & Dispatch</div>
              <div className="mt-1 font-mono text-base font-semibold text-[var(--text-primary)] tabular-nums">
                {report.publishedEventCount} ev / {report.publishedDispatchCount} jobs
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                {report.error ?? (report.eventsFanoutActive ? 'Fan-out bridge active' : 'cronforge.events.run_status')}
              </div>
            </div>
          </div>

          {canWrite && (
            <div className="flex flex-wrap items-end gap-2.5 max-w-2xl">
              <div className="flex-1 min-w-[220px]">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  NATS JetStream URL
                </label>
                <input
                  type="text"
                  value={natsUrl}
                  onChange={(e) => setNatsUrl(e.target.value)}
                  placeholder="nats://nats:4222"
                  className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleEnsureStreams()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <Network className="w-3.5 h-3.5" />
                {busy
                  ? lang === 'it'
                    ? 'Verifica…'
                    : 'Ensuring…'
                  : lang === 'it'
                    ? 'Connetti & Crea Stream'
                    : 'Connect & Ensure Streams'}
              </button>
            </div>
          )}

          {report.streams.length > 0 && (
            <div className="rounded-md border border-[var(--border-default)] overflow-hidden">
              <DataTable
                columns={columns}
                rows={report.streams}
                rowKey={(s) => s.name}
                emptyMessage="No streams"
              />
            </div>
          )}
        </div>
      )}
    </SectionCard>
  );
}
