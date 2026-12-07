import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { JobItem, SecretItem } from '../types';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer, RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

export function SecretsPage({ canWrite }: { canWrite: boolean }) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [secrets, setSecrets] = useState<SecretItem[]>([]);
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectSecret, setInspectSecret] = useState<SecretItem | null>(null);

  const [keyName, setKeyName] = useState('');
  const [value, setValue] = useState('');
  const [scope, setScope] = useState<'global' | 'job'>('global');
  const [jobId, setJobId] = useState('');
  const [description, setDescription] = useState('');

  const loadSecrets = useCallback(async () => {
    setLoading(true);
    try {
      const [secs, jbs] = await Promise.all([
        apiRequest<SecretItem[]>('/api/v1/secrets'),
        apiRequest<JobItem[]>('/api/v1/jobs').catch(() => [] as JobItem[]),
      ]);
      setSecrets(secs);
      setJobs(jbs);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load Vault secrets');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadSecrets();
  }, [loadSecrets]);

  const handleSave = async () => {
    try {
      await apiRequest('/api/v1/secrets', {
        method: 'POST',
        body: { keyName, value, scope, jobId: scope === 'job' ? jobId : null, description },
      });
      pushToast('success', `Secret ${keyName.toUpperCase()} encrypted with AES-256-GCM`);
      setDrawerOpen(false);
      setKeyName('');
      setValue('');
      setDescription('');
      await loadSecrets();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to store secret');
    }
  };

  const handleDelete = async (secret: SecretItem) => {
    try {
      await apiRequest(`/api/v1/secrets/${secret.id}`, { method: 'DELETE' });
      pushToast('info', `Deleted ${secret.keyName}`);
      await loadSecrets();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const columns: DataTableColumn<SecretItem>[] = [
    {
      key: 'keyName',
      header: t.secrets.keyName,
      render: (s) => (
        <div className="flex items-center gap-2">
          <KeyRound className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />
          <div>
            <div className="font-mono font-medium text-[var(--text-primary)]">{s.keyName}</div>
            {s.description && <div className="text-[11px] text-[var(--text-muted)]">{s.description}</div>}
          </div>
        </div>
      ),
    },
    {
      key: 'scope',
      header: t.secrets.scope,
      render: (s) => (
        <span className="text-xs text-[var(--text-secondary)]">
          {s.scope === 'global' ? t.secrets.scopeGlobal : `${t.secrets.scopeJob} (${s.jobId})`}
        </span>
      ),
    },
    {
      key: 'masked',
      header: 'Ciphertext Sentinel',
      render: (s) => <span className="font-mono text-xs text-[var(--text-muted)]">{s.maskedValue}</span>,
    },
    {
      key: 'kms',
      header: 'KMS Version',
      render: (s) => <span className="font-mono text-xs text-[var(--text-secondary)]">v{s.kmsKeyVersion} · AES-256-GCM</span>,
    },
    {
      key: 'updated',
      header: 'Updated',
      align: 'right',
      render: (s) => <span className="font-mono text-xs tabular-nums">{formatDateTime(s.updatedAt, lang)}</span>,
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (s) =>
        canWrite ? (
          <RowActionMenu
            actions={[
              {
                label: lang === 'it' ? 'Ruota valore' : 'Rotate',
                onClick: () => {
                  setKeyName(s.keyName);
                  setScope(s.scope);
                  setJobId(s.jobId ?? '');
                  setDescription(s.description);
                  setValue('');
                  setDrawerOpen(true);
                },
              },
              {
                label: t.common.delete,
                onClick: () => void handleDelete(s),
                danger: true,
              },
            ]}
          />
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.secrets.title}
        subtitle={t.secrets.subtitle}
        actions={
          canWrite && (
            <button
              type="button"
              onClick={() => {
                setKeyName('');
                setValue('');
                setScope('global');
                setJobId('');
                setDescription('');
                setDrawerOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.secrets.newSecret}
            </button>
          )
        }
      />

      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3 flex items-start gap-2.5 text-xs text-[var(--text-secondary)]">
        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
        <span>{t.secrets.redactionNotice}</span>
      </div>

      <SectionCard noPadding>
        <DataTable
          columns={columns}
          rows={secrets}
          rowKey={(s) => s.id}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(s) => setInspectSecret(s)}
        />
      </SectionCard>

      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t.secrets.newSecret}
        subtitle="Encrypted immediately with active KMS key (AES-256-GCM)"
        footer={
          <>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="px-3.5 py-2 text-xs rounded-md border border-[var(--border-default)] cursor-pointer"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={!keyName.trim() || !value}
              onClick={() => void handleSave()}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
            >
              {t.common.save}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.secrets.keyName}</label>
            <input
              type="text"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value.toUpperCase())}
              placeholder="DB_BACKUP_PASSWORD"
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.secrets.secretValue}</label>
            <input
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Enter plaintext value..."
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.secrets.scope}</label>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as 'global' | 'job')}
                className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              >
                <option value="global">{t.secrets.scopeGlobal}</option>
                <option value="job">{t.secrets.scopeJob}</option>
              </select>
            </div>
            {scope === 'job' && (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Job</label>
                <select
                  value={jobId}
                  onChange={(e) => setJobId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                >
                  <option value="">Select job...</option>
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            />
          </div>
        </div>
      </RightDrawer>

      {/* Read-Only Secret Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectSecret)}
        onClose={() => setInspectSecret(null)}
        widthClass="max-w-lg"
        title={inspectSecret ? inspectSecret.keyName : ''}
        subtitle={lang === 'it' ? 'Dettaglio segreto in sola lettura' : 'Read-only secret detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectSecret(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectSecret && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'ID', value: inspectSecret.id, mono: true },
                { label: t.secrets.keyName, value: inspectSecret.keyName, mono: true },
                {
                  label: t.secrets.scope,
                  value:
                    inspectSecret.scope === 'global'
                      ? t.secrets.scopeGlobal
                      : `${t.secrets.scopeJob}${inspectSecret.jobId ? ` (${jobs.find((j) => j.id === inspectSecret.jobId)?.name ?? inspectSecret.jobId})` : ''}`,
                },
                { label: lang === 'it' ? 'Valore mascherato' : 'Masked value', value: inspectSecret.maskedValue, mono: true },
                { label: 'KMS / Cipher', value: `v${inspectSecret.kmsKeyVersion} · AES-256-GCM`, mono: true },
                { label: lang === 'it' ? 'Creato da' : 'Created by', value: inspectSecret.createdBy, mono: true },
                { label: lang === 'it' ? 'Ultimo aggiornamento' : 'Updated at', value: formatDateTime(inspectSecret.updatedAt, lang), mono: true },
              ]}
            />
            {inspectSecret.description && (
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {lang === 'it' ? 'Descrizione' : 'Description'}
                </div>
                <p className="text-xs text-[var(--text-primary)] leading-relaxed">{inspectSecret.description}</p>
              </div>
            )}
            <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/60 p-3 text-xs text-[var(--text-secondary)]">
              {t.secrets.redactionNotice}
            </div>
          </div>
        )}
      </RightDrawer>
    </div>
  );
}
