import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  FolderLock,
  Plus,
  Server,
  Trash2,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type {
  AgentTransportStatus,
  AgentTransportStrategy,
  AllowedMountItem,
  BackupItem,
  ContainerNetworkMode,
  ContainerRuntimeStatus,
  DistributionConfig,
  EnrollmentTokenItem,
  IsolationMode,
  RemoteAgentItem,
  SandboxPolicy,
  SecuritySectionId,
} from '../types';
import { DistributionPanel } from '../components/DistributionPanel';
import {
  ClusterAndEndpointsPanel,
  FleetReleasesPanel,
} from '../components/EnterpriseGovernancePanels';
import { BackupsTabPanel, KmsTabPanel, OidcTabPanel } from '../components/security/OidcKmsBackupsTabs';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { AccessStateCard, PageHeader, SectionCard, type PageLoadError } from '../components/ui/PageHeader';
import { ConfirmModal, DetailInspector, RightDrawer, RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface SecurityOverview {
  oidc: {
    enabled: boolean;
    issuerUrl: string;
    clientId: string;
    jwksUri: string;
    pkceEnforced: boolean;
    roleClaim: string;
  };
  workerQueue: {
    mode: 'local-node' | 'rust-runner';
    agentTransport: AgentTransportStrategy;
    natsEnabled: boolean;
    natsUrl: string;
    streamName: string;
    maxConcurrentJobs: number;
  };
  sandboxPolicy: SandboxPolicy;
  containerRuntime: ContainerRuntimeStatus;
  allowedMounts: AllowedMountItem[];
  agents: RemoteAgentItem[];
  enrollmentTokens: EnrollmentTokenItem[];
  agentTransportStatus: AgentTransportStatus;
  kmsKeys: Array<{ version: number; status: string; createdAt: string; rotatedAt: string | null }>;
  backups: BackupItem[];
  kmsMode: string;
  distribution: DistributionConfig;
}

export function SecurityPage({
  section,
  canWrite,
}: {
  section: SecuritySectionId;
  canWrite: boolean;
}) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [overview, setOverview] = useState<SecurityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<PageLoadError | null>(null);
  const [backupLabel, setBackupLabel] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<BackupItem | null>(null);
  const [rotating, setRotating] = useState(false);
  const [probingNats, setProbingNats] = useState(false);

  // New mount form
  const [mountName, setMountName] = useState('');
  const [mountHostPath, setMountHostPath] = useState('');
  const [mountContainerPath, setMountContainerPath] = useState('');
  const [mountAccessMode, setMountAccessMode] = useState<'ro' | 'rw'>('ro');
  const [mountDesc, setMountDesc] = useState('');

  // New agent enrollment token form
  const [enrollName, setEnrollName] = useState('');
  const [enrollTags, setEnrollTags] = useState('lan-milano, on-prem');
  const [enrollHours, setEnrollHours] = useState(24);
  const [issuedEnrollToken, setIssuedEnrollToken] = useState<{ token: string; name: string; tags: string[] } | null>(null);
  const [installOs, setInstallOs] = useState<'unix' | 'windows'>('unix');

  // Read-only detail drawers
  const [inspectMount, setInspectMount] = useState<AllowedMountItem | null>(null);
  const [inspectAgent, setInspectAgent] = useState<RemoteAgentItem | null>(null);
  const [inspectBackup, setInspectBackup] = useState<BackupItem | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiRequest<SecurityOverview>('/api/v1/security/overview');
      setOverview(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load security overview';
      setLoadError({
        status: err instanceof ApiError ? err.status : undefined,
        code: err instanceof ApiError ? err.code : undefined,
        message: msg,
      });
      pushToast('error', msg);
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const copyText = (value: string) => {
    void navigator.clipboard.writeText(value);
    pushToast('success', t.common.copied);
  };

  const handleSaveOidc = async () => {
    if (!overview) return;
    try {
      await apiRequest('/api/v1/security/oidc', { method: 'PUT', body: overview.oidc });
      pushToast(
        'success',
        lang === 'it' ? 'Impostazioni SSO / OIDC salvate' : 'SSO / OIDC settings saved'
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleSaveSandboxPolicy = async () => {
    if (!overview) return;
    try {
      await apiRequest('/api/v1/security/sandbox-policy', { method: 'PUT', body: overview.sandboxPolicy });
      pushToast('success', lang === 'it' ? 'Policy sandbox salvata' : 'Sandbox policy saved');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleCreateMount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/v1/security/mounts', {
        method: 'POST',
        body: {
          name: mountName,
          hostPath: mountHostPath,
          containerPath: mountContainerPath,
          accessMode: mountAccessMode,
          description: mountDesc,
        },
      });
      pushToast('success', lang === 'it' ? 'Percorso aggiunto in allowlist' : 'Mount added to allowlist');
      setMountName('');
      setMountHostPath('');
      setMountContainerPath('');
      setMountDesc('');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Invalid mount path');
    }
  };

  const handleToggleMount = async (mount: AllowedMountItem) => {
    try {
      await apiRequest(`/api/v1/security/mounts/${mount.id}`, {
        method: 'PATCH',
        body: { enabled: !mount.enabled },
      });
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleDeleteMount = async (mountId: string) => {
    try {
      await apiRequest(`/api/v1/security/mounts/${mountId}`, { method: 'DELETE' });
      pushToast('success', lang === 'it' ? 'Percorso rimosso' : 'Mount removed');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleSaveWorkers = async () => {
    if (!overview) return;
    try {
      await apiRequest('/api/v1/security/worker-queue', { method: 'PUT', body: overview.workerQueue });
      pushToast('success', lang === 'it' ? 'Configurazione Worker e Trasporto salvata' : 'Worker & transport settings saved');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleProbeNats = async () => {
    if (!overview) return;
    setProbingNats(true);
    try {
      const res = await apiRequest<{ probe: { connected: boolean; error: string | null }; transportStatus: AgentTransportStatus }>(
        '/api/v1/security/transport/probe',
        { method: 'POST', body: { natsUrl: overview.workerQueue.natsUrl } }
      );
      setOverview({ ...overview, agentTransportStatus: res.transportStatus });
      if (res.probe.connected) {
        pushToast('success', `NATS JetStream online (${overview.workerQueue.natsUrl})`);
      } else {
        pushToast(
          'info',
          lang === 'it'
            ? `NATS non raggiungibile (${res.probe.error ?? 'offline'}) — attivo fallback HTTPS/SSE Outbound`
            : `NATS unreachable (${res.probe.error ?? 'offline'}) — HTTPS/SSE Outbound fallback active`
        );
      }
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Probe failed');
    } finally {
      setProbingNats(false);
    }
  };

  const handleCreateEnrollToken = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ record: EnrollmentTokenItem; rawTokenOnce: string }>(
        '/api/v1/security/agents/enrollment-tokens',
        {
          method: 'POST',
          body: {
            name: enrollName,
            tags: enrollTags.split(',').map((s) => s.trim()).filter(Boolean),
            expiresHours: Number(enrollHours),
          },
        }
      );
      setIssuedEnrollToken({ token: res.rawTokenOnce, name: res.record.name, tags: res.record.tags });
      setEnrollName('');
      pushToast('success', lang === 'it' ? 'Token di enrollment generato' : 'Enrollment token generated');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Token generation failed');
    }
  };

  const handleRevokeAgent = async (agentId: string) => {
    try {
      await apiRequest(`/api/v1/security/agents/${agentId}`, { method: 'DELETE' });
      pushToast('success', lang === 'it' ? 'Agent revocato' : 'Agent revoked');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Revoke failed');
    }
  };

  const handleUpdateAgentConcurrency = async (agent: RemoteAgentItem, maxConcurrentJobs: number) => {
    try {
      await apiRequest(`/api/v1/security/agents/${agent.id}`, {
        method: 'PATCH',
        body: { maxConcurrentJobs },
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Concorrenza ${agent.name} aggiornata a ${maxConcurrentJobs}`
          : `${agent.name} concurrency updated to ${maxConcurrentJobs}`
      );
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleRotateKms = async () => {
    setRotating(true);
    try {
      const res = await apiRequest<{
        newVersion: number;
        reencryptedSecrets: number;
        reencryptedWebhooks: number;
        reencryptedBackups?: number;
      }>('/api/v1/security/kms/rotate', { method: 'POST' });
      pushToast(
        'success',
        lang === 'it'
          ? `Rotazione completata a KMS v${res.newVersion} (${res.reencryptedSecrets} segreti, ${res.reencryptedWebhooks} webhook, ${res.reencryptedBackups ?? 0} backup ricifrati)`
          : `Rotated to KMS v${res.newVersion} (${res.reencryptedSecrets} secrets, ${res.reencryptedWebhooks} webhooks, ${res.reencryptedBackups ?? 0} backups re-encrypted)`
      );
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'KMS rotation failed');
    } finally {
      setRotating(false);
    }
  };

  const handleCreateBackup = async () => {
    try {
      const bkp = await apiRequest<BackupItem>('/api/v1/security/backups', {
        method: 'POST',
        body: { label: backupLabel },
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Backup cifrato creato (${bkp.id})`
          : `Encrypted backup created (${bkp.id})`
      );
      setBackupLabel('');
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Backup creation failed');
    }
  };

  const handleVerifyBackup = async (backupId: string) => {
    try {
      const res = await apiRequest<{ valid: boolean; counts: { jobs: number; secrets: number; webhooks: number } }>(
        `/api/v1/security/backups/${backupId}/verify`,
        { method: 'POST' }
      );
      pushToast(
        res.valid ? 'success' : 'error',
        res.valid
          ? lang === 'it'
            ? `Checksum verificato (${res.counts.jobs} job, ${res.counts.secrets} segreti)`
            : `Checksum verified (${res.counts.jobs} jobs, ${res.counts.secrets} secrets)`
          : lang === 'it'
            ? 'Anomalia rilevata nel checksum del backup!'
            : 'Backup checksum mismatch!'
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Verification failed');
    }
  };

  const handleRestoreBackup = async () => {
    if (!restoreTarget) return;
    try {
      const res = await apiRequest<{
        restored: { jobs: number; secrets: number; webhooks: number; allowedMounts: number; jobDependencies: number };
      }>(`/api/v1/security/backups/${restoreTarget.id}/restore`, { method: 'POST' });
      pushToast(
        'success',
        lang === 'it'
          ? `Snapshot ripristinato (${res.restored.jobs} job, ${res.restored.secrets} segreti, ${res.restored.jobDependencies} dipendenze DAG)`
          : `Snapshot restored (${res.restored.jobs} jobs, ${res.restored.secrets} secrets, ${res.restored.jobDependencies} DAG edges)`
      );
      setRestoreTarget(null);
      await loadOverview();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Restore failed');
    }
  };

  const serverOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://cronforge.example.com';

  const mountCols: DataTableColumn<AllowedMountItem>[] = [
    {
      key: 'name',
      header: lang === 'it' ? 'Cartella autorizzata' : 'Allowlist Mount',
      render: (m) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{m.name}</div>
          <div className="text-[11px] text-[var(--text-muted)]">{m.description || '—'}</div>
        </div>
      ),
    },
    {
      key: 'paths',
      header: 'Host → Container',
      render: (m) => (
        <div className="font-mono text-xs text-[var(--text-secondary)]">
          {m.hostPath} <span className="text-[var(--text-muted)]">→</span> {m.containerPath}
        </div>
      ),
    },
    {
      key: 'mode',
      header: lang === 'it' ? 'Accesso' : 'Access',
      render: (m) => (
        <span className={`font-mono text-xs font-medium ${m.accessMode === 'rw' ? 'text-amber-700 dark:text-amber-400' : 'text-[var(--text-secondary)]'}`}>
          {m.accessMode.toUpperCase()}
        </span>
      ),
    },
    {
      key: 'status',
      header: t.common.status,
      render: (m) => (
        <span className={`text-xs font-medium ${m.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-muted)]'}`}>
          {m.enabled ? t.common.active : t.common.paused}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (m) =>
        canWrite ? (
          <RowActionMenu
            actions={[
              {
                label: m.enabled
                  ? lang === 'it'
                    ? 'Disattiva'
                    : 'Disable'
                  : lang === 'it'
                    ? 'Attiva'
                    : 'Enable',
                onClick: () => void handleToggleMount(m),
              },
              {
                label: t.common.delete,
                onClick: () => void handleDeleteMount(m.id),
                danger: true,
              },
            ]}
          />
        ) : null,
    },
  ];

  const agentCols: DataTableColumn<RemoteAgentItem>[] = [
    {
      key: 'name',
      header: 'Agent / Host',
      render: (a) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{a.name}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">
            {a.id} · {a.osPlatform}/{a.arch} · v{a.runnerVersion}
          </div>
        </div>
      ),
    },
    {
      key: 'tags',
      header: lang === 'it' ? 'Tag di routing' : 'Routing Tags',
      render: (a) => <span className="font-mono text-xs text-[var(--text-secondary)]">{a.tags.join(' · ')}</span>,
    },
    {
      key: 'channel',
      header: lang === 'it' ? 'Trasporto' : 'Transport',
      render: (a) => (
        <span className="font-mono text-xs text-[var(--text-secondary)]">
          {a.transportMode === 'nats' ? 'NATS JetStream' : 'HTTPS/SSE Outbound'}
        </span>
      ),
    },
    {
      key: 'status',
      header: t.common.status,
      render: (a) => (
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-medium ${
            a.status === 'ONLINE' ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-muted)]'
          }`}
        >
          <span className={`w-2 h-2 rounded-full ${a.status === 'ONLINE' ? 'bg-emerald-500' : 'bg-[var(--text-muted)]'}`} />
          {a.status}
        </span>
      ),
    },
    {
      key: 'concurrency',
      header: lang === 'it' ? 'Slot / Aggiornamento' : 'Slots / Update',
      render: (a) => (
        <div className="flex items-center gap-2 font-mono text-xs">
          {canWrite ? (
            <select
              value={a.maxConcurrentJobs ?? 4}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => void handleUpdateAgentConcurrency(a, Number(e.target.value))}
              aria-label={`Max concurrency for ${a.name}`}
              className="px-1.5 py-0.5 text-xs font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            >
              {[1, 2, 4, 8, 12, 16, 32].map((n) => (
                <option key={n} value={n}>
                  {n}x
                </option>
              ))}
            </select>
          ) : (
            <span className="tabular-nums">{a.maxConcurrentJobs ?? 4}x</span>
          )}
          <span className="text-[11px] text-[var(--text-muted)]">{a.updateStatus || 'UP_TO_DATE'}</span>
        </div>
      ),
    },
    {
      key: 'heartbeat',
      header: 'Heartbeat',
      align: 'right',
      render: (a) => <span className="font-mono text-xs tabular-nums">{formatDateTime(a.lastHeartbeatAt, lang)}</span>,
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (a) =>
        canWrite ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleRevokeAgent(a.id);
            }}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-[var(--border-default)] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3 h-3" />
            {lang === 'it' ? 'Revoca' : 'Revoke'}
          </button>
        ) : null,
    },
  ];

  const backupCols: DataTableColumn<BackupItem>[] = [
    {
      key: 'label',
      header: 'Snapshot',
      render: (b) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{b.label}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">{b.id} · KMS v{b.kmsKeyVersion}</div>
        </div>
      ),
    },
    {
      key: 'checksum',
      header: 'Checksum SHA-256',
      render: (b) => <span className="font-mono text-xs text-[var(--text-secondary)]">{b.checksumSha256.slice(0, 24)}…</span>,
    },
    {
      key: 'size',
      header: lang === 'it' ? 'Dimensione' : 'Size',
      align: 'right',
      render: (b) => <span className="font-mono text-xs tabular-nums">{(b.sizeBytes / 1024).toFixed(1)} KB</span>,
    },
    {
      key: 'created',
      header: lang === 'it' ? 'Creato il' : 'Created',
      align: 'right',
      render: (b) => <span className="font-mono text-xs tabular-nums">{formatDateTime(b.createdAt, lang)}</span>,
    },
    {
      key: 'verify',
      header: t.common.actions,
      align: 'right',
      render: (b) =>
        canWrite ? (
          <RowActionMenu
            actions={[
              { label: t.security.verifyChecksum, onClick: () => void handleVerifyBackup(b.id) },
              {
                label: lang === 'it' ? 'Ripristina' : 'Restore',
                onClick: () => setRestoreTarget(b),
                danger: true,
              },
            ]}
          />
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleVerifyBackup(b.id);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[var(--border-default)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {t.security.verifyChecksum}
          </button>
        ),
    },
  ];

  const sectionMeta = t.security.sections[section];

  return (
    <div className="space-y-5">
      <PageHeader title={sectionMeta.title} subtitle={sectionMeta.subtitle} />

      {!overview && loading && (
        <div className="space-y-4 animate-pulse" aria-busy="true">
          <div className="h-44 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]" />
          <div className="h-56 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]" />
        </div>
      )}

      {!overview && !loading && loadError && (
        <AccessStateCard
          error={loadError}
          lang={lang}
          requiredPermission="security:read"
          onRetry={() => void loadOverview()}
        />
      )}

      {/* SECTION: RELEASE / DISTRIBUTION */}
      {overview && section === 'distribution' && (
        <DistributionPanel
          config={overview.distribution}
          canWrite={canWrite}
          lang={lang}
          serverOrigin={serverOrigin}
          onConfigSaved={(next) => setOverview({ ...overview, distribution: next })}
        />
      )}

      {/* SECTION: SANDBOX & ALLOWLIST MOUNTS */}
      {overview && section === 'sandbox' && (
        <div className="space-y-5">
          <SectionCard
            title={lang === 'it' ? 'Motore container e policy sandbox effimere' : 'Container Engine & Ephemeral Sandbox Policy'}
            description={
              overview.containerRuntime.available
                ? lang === 'it'
                  ? `${overview.containerRuntime.engine?.toUpperCase()} v${overview.containerRuntime.version} — pronto per isolamento container effimero (--rm --read-only --cap-drop=ALL)`
                  : `${overview.containerRuntime.engine?.toUpperCase()} v${overview.containerRuntime.version} — ready for ephemeral container isolation (--rm --read-only --cap-drop=ALL)`
                : lang === 'it'
                  ? 'Daemon Docker/Podman non rilevato su questo host — attivo fallback automatico sicuro su sandbox locale isolata'
                  : 'Docker/Podman daemon not detected on this host — automatic safe fallback to isolated local sandbox active'
            }
          >
            <div className="space-y-4 max-w-3xl">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 text-xs border border-[var(--border-default)] rounded-md p-3 bg-[var(--bg-canvas)]">
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {lang === 'it' ? 'Motore container' : 'Container Daemon'}
                  </div>
                  <div
                    className={`font-mono font-semibold mt-0.5 ${
                      overview.containerRuntime.available
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {overview.containerRuntime.available
                      ? `${overview.containerRuntime.engine} (${overview.containerRuntime.version})`
                      : lang === 'it'
                        ? 'Non disponibile · Fallback locale'
                        : 'Unavailable · Fallback Local'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {lang === 'it' ? 'Flag di hardening' : 'Hardening Flags'}
                  </div>
                  <div className="font-mono text-[var(--text-primary)] mt-0.5">--rm --read-only --cap-drop=ALL</div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {lang === 'it' ? 'Cartelle autorizzate' : 'Allowlisted Mounts'}
                  </div>
                  <div className="font-mono text-[var(--text-primary)] mt-0.5 tabular-nums">
                    {overview.allowedMounts.filter((m) => m.enabled).length} / {overview.allowedMounts.length}{' '}
                    {lang === 'it' ? 'attive' : 'active'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Isolamento predefinito' : 'Default Isolation'}
                  </label>
                  <select
                    value={overview.sandboxPolicy.defaultIsolation}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        sandboxPolicy: {
                          ...overview.sandboxPolicy,
                          defaultIsolation: e.target.value as IsolationMode,
                        },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  >
                    <option value="local">local-sandbox</option>
                    <option value="docker">docker-ephemeral</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'RAM predefinita (MB)' : 'Default RAM (MB)'}
                  </label>
                  <input
                    type="number"
                    min={64}
                    max={16384}
                    value={overview.sandboxPolicy.defaultMemoryMb}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        sandboxPolicy: { ...overview.sandboxPolicy, defaultMemoryMb: Number(e.target.value) },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'CPU predefinita (vCPU)' : 'Default CPU (vCPU)'}
                  </label>
                  <input
                    type="number"
                    step="0.25"
                    min={0.1}
                    max={16}
                    value={overview.sandboxPolicy.defaultCpuLimit}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        sandboxPolicy: { ...overview.sandboxPolicy, defaultCpuLimit: Number(e.target.value) },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Rete predefinita' : 'Default Network'}
                  </label>
                  <select
                    value={overview.sandboxPolicy.defaultNetworkMode}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        sandboxPolicy: {
                          ...overview.sandboxPolicy,
                          defaultNetworkMode: e.target.value as ContainerNetworkMode,
                        },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  >
                    <option value="none">{lang === 'it' ? 'none (senza rete)' : 'none (zero network)'}</option>
                    <option value="bridge">bridge (outbound SFTP/SMTP)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {(['bash', 'python3', 'node', 'powershell'] as const).map((rt) => (
                  <div key={rt}>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1 font-mono">
                      {lang === 'it' ? `Immagine (${rt})` : `Image (${rt})`}
                    </label>
                    <input
                      type="text"
                      value={overview.sandboxPolicy.defaultImages[rt]}
                      onChange={(e) =>
                        setOverview({
                          ...overview,
                          sandboxPolicy: {
                            ...overview.sandboxPolicy,
                            defaultImages: {
                              ...overview.sandboxPolicy.defaultImages,
                              [rt]: e.target.value,
                            },
                          },
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                    />
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overview.sandboxPolicy.allowFallbackToLocal}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        sandboxPolicy: { ...overview.sandboxPolicy, allowFallbackToLocal: e.target.checked },
                      })
                    }
                    className="accent-[var(--accent-primary)]"
                  />
                  {lang === 'it'
                    ? 'Consenti fallback automatico a sandbox locale con segnalazione esplicita quando Docker non è disponibile'
                    : 'Allow automatic fallback to local sandbox with clear notice when Docker daemon is unavailable'}
                </label>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => void handleSaveSandboxPolicy()}
                    className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
                  >
                    {t.common.save}
                  </button>
                )}
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title={lang === 'it' ? 'Allowlist Cartelle Aziendali (Host Mounts)' : 'Allowlisted Host Directories'}
            description={
              lang === 'it'
                ? 'Solo le cartelle pre-approvate in questa tabella possono essere montate nei container dei job. Percorsi di sistema (/etc, /proc, docker.sock) e traversal (..) sono bloccati lato server.'
                : 'Only pre-approved paths listed here can be mounted into job containers. System paths and path traversal are strictly blocked server-side.'
            }
          >
            {canWrite && (
              <form onSubmit={handleCreateMount} className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 mb-5 pb-5 border-b border-[var(--border-divider)]">
                <input
                  type="text"
                  required
                  value={mountName}
                  onChange={(e) => setMountName(e.target.value)}
                  placeholder={lang === 'it' ? 'Nome (es. Export ERP)' : 'Name (e.g. ERP Exports)'}
                  className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <input
                  type="text"
                  required
                  value={mountHostPath}
                  onChange={(e) => setMountHostPath(e.target.value)}
                  placeholder="/mnt/nas/exports"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <input
                  type="text"
                  required
                  value={mountContainerPath}
                  onChange={(e) => setMountContainerPath(e.target.value)}
                  placeholder="/data/exports"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <select
                  value={mountAccessMode}
                  onChange={(e) => setMountAccessMode(e.target.value as 'ro' | 'rw')}
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                >
                  <option value="ro">RO (Read-Only)</option>
                  <option value="rw">RW (Read-Write)</option>
                </select>
                <input
                  type="text"
                  value={mountDesc}
                  onChange={(e) => setMountDesc(e.target.value)}
                  placeholder={lang === 'it' ? 'Note opzionali...' : 'Optional notes...'}
                  className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
                >
                  <FolderLock className="w-3.5 h-3.5" />
                  {lang === 'it' ? 'Aggiungi' : 'Add Mount'}
                </button>
              </form>
            )}
            <DataTable
              columns={mountCols}
              rows={overview.allowedMounts}
              rowKey={(m) => m.id}
              emptyMessage={t.common.noData}
              onRowClick={(m) => setInspectMount(m)}
            />
          </SectionCard>
        </div>
      )}

      {/* SECTION: AGENTS, DUAL TRANSPORT & REMOTE ON-PREM FLEET */}
      {overview && section === 'workers' && (
        <div className="space-y-5">
          <SectionCard
            title={
              lang === 'it'
                ? 'Motore esecuzione e doppio canale trasporto agent (NATS JetStream + HTTPS/SSE)'
                : 'Execution Engine & Dual Agent Transport (NATS JetStream + HTTPS/SSE)'
            }
            description={
              lang === 'it'
                ? 'Modalità Auto usa NATS JetStream (massime prestazioni, latenza sub-ms) quando raggiungibile e ripiega su HTTPS/SSE Outbound (porta 443) dietro firewall restrittivi.'
                : 'Auto mode prefers NATS JetStream (highest performance, sub-ms latency) when reachable and falls back transparently to firewall-friendly HTTPS/SSE Outbound.'
            }
          >
            <div className="space-y-4 max-w-3xl">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs border border-[var(--border-default)] rounded-md p-3 bg-[var(--bg-canvas)]">
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {lang === 'it' ? 'Canale attivo effettivo' : 'Effective Active Channel'}
                  </div>
                  <div className="font-mono font-semibold text-[var(--accent-primary)] mt-0.5">
                    {overview.agentTransportStatus.effectiveChannel === 'nats'
                      ? 'NATS JetStream (Fast Path)'
                      : 'HTTPS/SSE Outbound (443)'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {lang === 'it' ? 'Stato broker NATS' : 'NATS Broker Status'}
                  </div>
                  <div
                    className={`font-mono mt-0.5 ${
                      overview.agentTransportStatus.natsConnected
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {overview.agentTransportStatus.natsConnected
                      ? lang === 'it'
                        ? 'Connesso'
                        : 'Connected'
                      : lang === 'it'
                        ? 'Standby / Non raggiungibile'
                        : 'Standby / Unreachable'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {lang === 'it' ? 'Agent SSE connessi' : 'Connected SSE Agents'}
                  </div>
                  <div className="font-mono text-[var(--text-primary)] mt-0.5 tabular-nums">
                    {overview.agentTransportStatus.sseSubscribersCount}{' '}
                    {lang === 'it' ? 'stream attivi' : 'active stream(s)'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Backend esecuzione locale' : 'Local Execution Backend'}
                  </label>
                  <select
                    value={overview.workerQueue.mode}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        workerQueue: { ...overview.workerQueue, mode: e.target.value as 'local-node' | 'rust-runner' },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  >
                    <option value="local-node">local-node (Node 22 Sandbox)</option>
                    <option value="rust-runner">rust-runner (Rust PGID / Win Job Objects)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Strategia trasporto agent' : 'Agent Transport Strategy'}
                  </label>
                  <select
                    value={overview.workerQueue.agentTransport || 'auto'}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        workerQueue: {
                          ...overview.workerQueue,
                          agentTransport: e.target.value as AgentTransportStrategy,
                          natsEnabled: e.target.value !== 'https-sse',
                        },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  >
                    <option value="auto">Auto (Best Performance: NATS → HTTPS/SSE)</option>
                    <option value="nats">NATS JetStream (Cluster / High Throughput)</option>
                    <option value="https-sse">HTTPS/SSE Outbound Only (Firewall 443)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Job concorrenti massimi' : 'Max Concurrent Jobs'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={64}
                    value={overview.workerQueue.maxConcurrentJobs}
                    onChange={(e) =>
                      setOverview({
                        ...overview,
                        workerQueue: { ...overview.workerQueue, maxConcurrentJobs: Number(e.target.value) },
                      })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">URL NATS JetStream</label>
                  <input
                    type="text"
                    value={overview.workerQueue.natsUrl}
                    onChange={(e) =>
                      setOverview({ ...overview, workerQueue: { ...overview.workerQueue, natsUrl: e.target.value } })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Nome stream JetStream' : 'JetStream Stream Name'}
                  </label>
                  <input
                    type="text"
                    value={overview.workerQueue.streamName}
                    onChange={(e) =>
                      setOverview({ ...overview, workerQueue: { ...overview.workerQueue, streamName: e.target.value } })
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={probingNats}
                  onClick={() => void handleProbeNats()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Activity className="w-3.5 h-3.5" />
                  {probingNats
                    ? lang === 'it'
                      ? 'Verifica...'
                      : 'Probing...'
                    : lang === 'it'
                      ? 'Testa NATS JetStream'
                      : 'Probe NATS JetStream'}
                </button>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => void handleSaveWorkers()}
                    className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
                  >
                    {t.common.save}
                  </button>
                )}
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title={lang === 'it' ? 'Flotta Agent Remoti On-Prem (Linux / macOS / Windows)' : 'On-Prem Remote Agent Fleet (Linux / macOS / Windows)'}
            description={
              lang === 'it'
                ? 'Registra un Agent sulla rete interna aziendale (LAN/NAS/Windows Server) usando un token monouso. Nessuna porta in ingresso richiesta sul firewall del cliente.'
                : 'Enroll an Agent inside a private corporate LAN (NAS/Windows/Linux) using a one-time token. Zero inbound firewall ports required.'
            }
          >
            {canWrite && (
              <form onSubmit={handleCreateEnrollToken} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 mb-4 pb-4 border-b border-[var(--border-divider)]">
                <input
                  type="text"
                  required
                  value={enrollName}
                  onChange={(e) => setEnrollName(e.target.value)}
                  placeholder={lang === 'it' ? 'Nome Agent (es. win-erp-milano)' : 'Agent name (e.g. win-erp-01)'}
                  className="sm:col-span-2 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <input
                  type="text"
                  value={enrollTags}
                  onChange={(e) => setEnrollTags(e.target.value)}
                  placeholder="lan-milano, win-erp"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={enrollHours}
                  onChange={(e) => setEnrollHours(Number(e.target.value))}
                  title="Token validity (hours)"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {lang === 'it' ? 'Genera Token' : 'Issue Token'}
                </button>
              </form>
            )}

            {issuedEnrollToken && (
              <div className="mb-5 p-3.5 rounded-md border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                    {lang === 'it'
                      ? `Token di Enrollment Monouso (${issuedEnrollToken.name}) — copialo ora:`
                      : `One-time Enrollment Token (${issuedEnrollToken.name}) — copy now:`}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setInstallOs('unix')}
                      className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                        installOs === 'unix'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Linux / macOS
                    </button>
                    <button
                      type="button"
                      onClick={() => setInstallOs('windows')}
                      className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                        installOs === 'windows'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Windows PowerShell
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-xs font-mono px-2.5 py-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-default)] overflow-x-auto">
                    {installOs === 'unix'
                      ? `npx tsx agent/worker.ts --server ${serverOrigin} --enroll-token ${issuedEnrollToken.token} --name "${issuedEnrollToken.name}"`
                      : `npx tsx agent\\worker.ts --server ${serverOrigin} --enroll-token ${issuedEnrollToken.token} --name "${issuedEnrollToken.name}"`}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      copyText(
                        installOs === 'unix'
                          ? `npx tsx agent/worker.ts --server ${serverOrigin} --enroll-token ${issuedEnrollToken.token} --name "${issuedEnrollToken.name}"`
                          : `npx tsx agent\\worker.ts --server ${serverOrigin} --enroll-token ${issuedEnrollToken.token} --name "${issuedEnrollToken.name}"`
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--accent-primary)] cursor-pointer whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {t.common.copy}
                  </button>
                </div>
              </div>
            )}

            <DataTable
              columns={agentCols}
              rows={overview.agents}
              rowKey={(a) => a.id}
              onRowClick={(a) => setInspectAgent(a)}
              emptyMessage={
                lang === 'it'
                  ? 'Nessun Agent remoto registrato. Genera un token di enrollment sopra per collegare un server on-prem.'
                  : 'No remote agents enrolled yet. Issue an enrollment token above to connect an on-prem server.'
              }
            />
          </SectionCard>

          <FleetReleasesPanel canWrite={canWrite} lang={lang} />
        </div>
      )}

      {/* SECTION: CLUSTER HA & ENDPOINT PROTECTION */}
      {overview && section === 'cluster' && <ClusterAndEndpointsPanel canWrite={canWrite} lang={lang} />}

      {/* SECTION: SSO / OIDC */}
      {overview && section === 'oidc' && (
        <OidcTabPanel
          oidc={overview.oidc}
          canWrite={canWrite}
          saveLabel={t.common.save}
          lang={lang}
          onChange={(oidc) => setOverview({ ...overview, oidc })}
          onSave={() => void handleSaveOidc()}
        />
      )}

      {/* SECTION: KMS */}
      {overview && section === 'kms' && (
        <KmsTabPanel
          kmsMode={overview.kmsMode}
          kmsKeys={overview.kmsKeys}
          canWrite={canWrite}
          rotating={rotating}
          rotateLabel={t.security.rotateKms}
          statusHeader={t.common.status}
          noDataLabel={t.common.noData}
          lang={lang}
          onRotate={() => void handleRotateKms()}
        />
      )}

      {/* SECTION: BACKUPS & RETENTION */}
      {overview && section === 'backups' && (
        <BackupsTabPanel
          backups={overview.backups}
          backupCols={backupCols}
          backupLabel={backupLabel}
          canWrite={canWrite}
          createBackupLabel={t.security.createBackup}
          noDataLabel={t.common.noData}
          lang={lang}
          onBackupLabelChange={setBackupLabel}
          onCreateBackup={() => void handleCreateBackup()}
          onInspectBackup={(b) => setInspectBackup(b)}
        />
      )}

      {/* Read-Only Allowed Mount Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectMount)}
        onClose={() => setInspectMount(null)}
        widthClass="max-w-lg"
        title={inspectMount ? inspectMount.name : ''}
        subtitle={lang === 'it' ? 'Dettaglio mount in sola lettura' : 'Read-only mount detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectMount(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectMount && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'ID', value: inspectMount.id, mono: true },
                { label: t.common.status, value: inspectMount.enabled ? t.common.active : t.common.paused },
                { label: lang === 'it' ? 'Percorso host' : 'Host Path', value: inspectMount.hostPath, mono: true },
                { label: lang === 'it' ? 'Percorso container' : 'Container Path', value: inspectMount.containerPath, mono: true },
                { label: lang === 'it' ? 'Modalità accesso' : 'Access mode', value: inspectMount.accessMode.toUpperCase(), mono: true },
                { label: lang === 'it' ? 'Creato da' : 'Created by', value: inspectMount.createdBy, mono: true },
                { label: lang === 'it' ? 'Creato il' : 'Created at', value: formatDateTime(inspectMount.createdAt, lang), mono: true },
              ]}
            />
            {inspectMount.description && (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {lang === 'it' ? 'Descrizione' : 'Description'}
                </div>
                <p className="text-xs text-[var(--text-primary)] leading-relaxed">{inspectMount.description}</p>
              </div>
            )}
          </div>
        )}
      </RightDrawer>

      {/* Read-Only Remote Agent Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectAgent)}
        onClose={() => setInspectAgent(null)}
        widthClass="max-w-lg"
        title={inspectAgent ? inspectAgent.name : ''}
        subtitle={lang === 'it' ? 'Dettaglio agent in sola lettura' : 'Read-only agent detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectAgent(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectAgent && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'ID Agent', value: inspectAgent.id, mono: true },
                { label: t.common.status, value: inspectAgent.status, mono: true },
                { label: 'OS / Arch', value: `${inspectAgent.osPlatform}/${inspectAgent.arch}`, mono: true },
                { label: lang === 'it' ? 'Versione runner' : 'Runner Version', value: `v${inspectAgent.runnerVersion}`, mono: true },
                {
                  label: lang === 'it' ? 'Trasporto' : 'Transport',
                  value: inspectAgent.transportMode === 'nats' ? 'NATS JetStream' : 'HTTPS/SSE Outbound',
                  mono: true,
                },
                { label: lang === 'it' ? 'Slot concorrenti' : 'Max concurrent jobs', value: `${inspectAgent.maxConcurrentJobs ?? 4}x`, mono: true },
                { label: lang === 'it' ? 'Stato aggiornamento' : 'Update Status', value: inspectAgent.updateStatus || 'UP_TO_DATE', mono: true },
                { label: lang === 'it' ? 'Prefisso token' : 'Token Prefix', value: `${inspectAgent.tokenPrefix}…`, mono: true },
                {
                  label: lang === 'it' ? 'mTLS verificato' : 'mTLS Verified',
                  value: inspectAgent.mtlsVerified ? (lang === 'it' ? 'Sì' : 'Yes') : 'No',
                },
                { label: 'Heartbeat', value: formatDateTime(inspectAgent.lastHeartbeatAt, lang), mono: true },
                { label: lang === 'it' ? 'Registrato il' : 'Enrolled at', value: formatDateTime(inspectAgent.createdAt, lang), mono: true },
              ]}
            />
            {inspectAgent.tags.length > 0 && (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {lang === 'it' ? 'Tag di routing' : 'Routing Tags'}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {inspectAgent.tags.map((tag) => (
                    <span
                      key={tag}
                      className="px-2 py-0.5 text-[11px] font-mono rounded bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-default)]"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </RightDrawer>

      {/* Read-Only Backup Snapshot Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectBackup)}
        onClose={() => setInspectBackup(null)}
        widthClass="max-w-lg"
        title={inspectBackup ? inspectBackup.label : ''}
        subtitle={lang === 'it' ? 'Dettaglio snapshot in sola lettura' : 'Read-only snapshot detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectBackup(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectBackup && (
          <DetailInspector
            items={[
              { label: 'ID Snapshot', value: inspectBackup.id, mono: true },
              { label: lang === 'it' ? 'Etichetta' : 'Label', value: inspectBackup.label },
              { label: lang === 'it' ? 'Versione KMS' : 'KMS Version', value: `v${inspectBackup.kmsKeyVersion} · AES-256-GCM`, mono: true },
              { label: lang === 'it' ? 'Dimensione' : 'Size', value: `${(inspectBackup.sizeBytes / 1024).toFixed(1)} KB`, mono: true },
              { label: lang === 'it' ? 'Creato da' : 'Created by', value: inspectBackup.createdBy, mono: true },
              { label: lang === 'it' ? 'Creato il' : 'Created at', value: formatDateTime(inspectBackup.createdAt, lang), mono: true },
              { label: 'Checksum SHA-256', value: inspectBackup.checksumSha256, mono: true },
            ]}
          />
        )}
      </RightDrawer>

      <ConfirmModal
        open={Boolean(restoreTarget)}
        title={lang === 'it' ? 'Ripristina Snapshot Cifrato' : 'Restore Encrypted Snapshot'}
        description={
          restoreTarget
            ? lang === 'it'
              ? `Confermi il ripristino transazionale dello snapshot "${restoreTarget.label}" (${restoreTarget.id})? Lo SHA-256 verrà verificato prima della sovrascrittura atomica di job, segreti, webhook, mount e dipendenze DAG.`
              : `Confirm transactional restore of snapshot "${restoreTarget.label}" (${restoreTarget.id})? SHA-256 checksum will be verified before atomically restoring jobs, secrets, webhooks, mounts, and DAG dependencies.`
            : ''
        }
        confirmLabel={lang === 'it' ? 'Ripristina Snapshot' : 'Restore Snapshot'}
        cancelLabel={t.common.cancel}
        danger
        onConfirm={() => void handleRestoreBackup()}
        onCancel={() => setRestoreTarget(null)}
      />
    </div>
  );
}
