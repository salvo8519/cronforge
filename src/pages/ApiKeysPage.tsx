import { useState } from 'react';
import { BookOpen, Copy, FileJson, Plus, ShieldOff } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import { useApiQuery } from '../hooks/useApiQuery';
import type { ApiKeyItem, RateLimitTier } from '../types';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { FormField } from '../components/ui/FormField';
import { AccessStateCard, PageHeader, SectionCard } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer } from '../components/ui/RightDrawer';
import { StateBanner } from '../components/ui/StateBanner';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

const KEY_SCOPES = ['jobs:read', 'jobs:write', 'jobs:run', 'runs:read', 'runs:kill', 'secrets:read', 'audit:read'];

export function ApiKeysPage({ canWrite }: { canWrite: boolean }) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rawKeyOnce, setRawKeyOnce] = useState<string | null>(null);
  const [openApiPreview, setOpenApiPreview] = useState<string | null>(null);
  const [inspectKey, setInspectKey] = useState<ApiKeyItem | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyItem | null>(null);
  const [revoking, setRevoking] = useState(false);

  const [name, setName] = useState('');
  const [tier, setTier] = useState<RateLimitTier>('standard');
  const [scopes, setScopes] = useState<string[]>(['jobs:read', 'jobs:run', 'runs:read']);

  const {
    data: keysData,
    loading,
    error: loadError,
    reload: loadKeys,
  } = useApiQuery<ApiKeyItem[]>(() => apiRequest<ApiKeyItem[]>('/api/v1/api-keys'));

  const keys = keysData ?? [];

  const handleCreate = async () => {
    try {
      const res = await apiRequest<{ rawKeyOnce: string }>('/api/v1/api-keys', {
        method: 'POST',
        body: { name, rateLimitTier: tier, scopes },
      });
      setRawKeyOnce(res.rawKeyOnce);
      setDrawerOpen(false);
      setName('');
      pushToast('success', lang === 'it' ? 'Chiave API generata' : 'API key generated');
      await loadKeys();
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error
          ? err.message
          : lang === 'it'
            ? 'Creazione chiave API non riuscita'
            : 'Failed to create API key',
      );
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await apiRequest(`/api/v1/api-keys/${revokeTarget.id}/revoke`, { method: 'POST' });
      pushToast('info', lang === 'it' ? `Chiave revocata: ${revokeTarget.name}` : `Revoked ${revokeTarget.name}`);
      setRevokeTarget(null);
      await loadKeys();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : lang === 'it' ? 'Revoca non riuscita' : 'Revoke failed');
    } finally {
      setRevoking(false);
    }
  };

  const inspectOpenApi = async () => {
    try {
      const resp = await fetch(`/api/v1/openapi.json?lang=${lang}`, { credentials: 'include' });
      const json = await resp.json();
      setOpenApiPreview(JSON.stringify(json, null, 2));
    } catch {
      pushToast(
        'error',
        lang === 'it' ? 'Caricamento specifica OpenAPI 3.1 non riuscito' : 'Failed to load OpenAPI 3.1 schema',
      );
    }
  };

  const columns: DataTableColumn<ApiKeyItem>[] = [
    {
      key: 'name',
      header: lang === 'it' ? 'Nome chiave' : 'Key Name',
      render: (k) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{k.name}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)]">{k.keyPrefix}••••••••</div>
        </div>
      ),
    },
    {
      key: 'tier',
      header: t.apiKeys.tier,
      render: (k) => (
        <span className="font-mono text-xs text-[var(--text-secondary)]">
          {k.rateLimitTier} (
          {k.rateLimitTier === 'enterprise' ? '2400/m' : k.rateLimitTier === 'elevated' ? '600/m' : '120/m'})
        </span>
      ),
    },
    {
      key: 'scopes',
      header: t.apiKeys.scopes,
      render: (k) => <span className="font-mono text-xs text-[var(--text-secondary)]">{k.scopes.join(' · ')}</span>,
    },
    {
      key: 'status',
      header: t.common.status,
      render: (k) => (
        <span
          className={`text-xs font-medium ${k.revoked ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}
        >
          {k.revoked ? t.apiKeys.revoked : t.common.active}
        </span>
      ),
    },
    {
      key: 'lastUsed',
      header: lang === 'it' ? 'Ultimo utilizzo' : 'Last Used',
      align: 'right',
      render: (k) => <span className="font-mono text-xs tabular-nums">{formatDateTime(k.lastUsedAt, lang)}</span>,
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (k) =>
        canWrite && !k.revoked ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRevokeTarget(k);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-[var(--border-default)] text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
          >
            <ShieldOff className="w-3 h-3" />
            {t.apiKeys.revoke}
          </button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.apiKeys.title}
        subtitle={t.apiKeys.subtitle}
        actions={
          <>
            <a
              href={`/api/docs?lang=${lang}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
            >
              <BookOpen className="w-3.5 h-3.5" />
              {t.apiKeys.openScalar}
            </a>
            <button
              type="button"
              onClick={() => void inspectOpenApi()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
            >
              <FileJson className="w-3.5 h-3.5" />
              {t.apiKeys.openSpec}
            </button>
            {canWrite && (
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {t.apiKeys.newKey}
              </button>
            )}
          </>
        }
      />

      {rawKeyOnce && (
        <StateBanner
          tone="success"
          title={t.apiKeys.rawKeyNotice}
          message={rawKeyOnce}
          className="font-mono break-all"
          action={
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(rawKeyOnce);
                pushToast('info', t.common.copied);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-sans rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              {t.common.copy}
            </button>
          }
        />
      )}

      {loadError && keys.length === 0 ? (
        <AccessStateCard
          error={loadError}
          lang={lang}
          requiredPermission="apikeys:read"
          onRetry={() => void loadKeys()}
        />
      ) : (
        <SectionCard noPadding>
          <DataTable
            columns={columns}
            rows={keys}
            rowKey={(k) => k.id}
            loading={loading}
            emptyMessage={t.common.noData}
            onRowClick={(k) => setInspectKey(k)}
          />
        </SectionCard>
      )}

      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t.apiKeys.newKey}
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
              disabled={!name.trim() || scopes.length === 0}
              onClick={() => void handleCreate()}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
            >
              {t.common.create}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField id="cf-apikey-name" label={lang === 'it' ? 'Nome chiave' : 'Key Name'} required>
            <input
              id="cf-apikey-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={lang === 'it' ? 'es. Integrazione ERP / CI' : 'CI Deployment Trigger'}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </FormField>
          <FormField id="cf-apikey-tier" label={t.apiKeys.tier}>
            <select
              id="cf-apikey-tier"
              value={tier}
              onChange={(e) => setTier(e.target.value as RateLimitTier)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            >
              <option value="standard">standard (120 req/min)</option>
              <option value="elevated">elevated (600 req/min)</option>
              <option value="enterprise">enterprise (2400 req/min)</option>
            </select>
          </FormField>
          <FormField
            id="cf-apikey-scopes"
            label={t.apiKeys.scopes}
            hint={
              lang === 'it'
                ? 'Seleziona i permessi minimi necessari per il chiamante.'
                : 'Select the minimum permissions required by this client.'
            }
          >
            <div id="cf-apikey-scopes" className="grid grid-cols-2 gap-2 pt-0.5">
              {KEY_SCOPES.map((sc) => {
                const checked = scopes.includes(sc);
                return (
                  <label key={sc} className="flex items-center gap-2 text-xs font-mono cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setScopes((prev) => (checked ? prev.filter((s) => s !== sc) : [...prev, sc]))
                      }
                      className="accent-[var(--accent-primary)]"
                    />
                    {sc}
                  </label>
                );
              })}
            </div>
          </FormField>
        </div>
      </RightDrawer>

      <RightDrawer
        open={Boolean(openApiPreview)}
        onClose={() => setOpenApiPreview(null)}
        widthClass="max-w-3xl"
        title="OpenAPI 3.1 Specification (/api/v1/openapi.json)"
      >
        <pre className="p-3.5 rounded-md bg-[#0f141a] text-slate-200 font-mono text-xs overflow-auto max-h-[75vh] cf-scroll">
          {openApiPreview}
        </pre>
      </RightDrawer>

      {/* Read-Only API Key Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectKey)}
        onClose={() => setInspectKey(null)}
        widthClass="max-w-lg"
        title={inspectKey ? inspectKey.name : ''}
        subtitle={lang === 'it' ? 'Dettaglio chiave API in sola lettura' : 'Read-only API key detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectKey(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectKey && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'ID', value: inspectKey.id, mono: true },
                { label: lang === 'it' ? 'Prefisso chiave' : 'Key prefix', value: `${inspectKey.keyPrefix}…`, mono: true },
                { label: t.common.status, value: inspectKey.revoked ? t.apiKeys.revoked : t.common.active },
                { label: t.apiKeys.tier, value: inspectKey.rateLimitTier, mono: true },
                { label: lang === 'it' ? 'Creata da' : 'Created by', value: inspectKey.createdBy, mono: true },
                { label: lang === 'it' ? 'Creata il' : 'Created at', value: formatDateTime(inspectKey.createdAt, lang), mono: true },
                { label: lang === 'it' ? 'Ultimo utilizzo' : 'Last used', value: formatDateTime(inspectKey.lastUsedAt, lang), mono: true },
              ]}
            />
            <div>
              <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">{t.apiKeys.scopes}</div>
              <div className="flex flex-wrap gap-1.5">
                {inspectKey.scopes.map((sc) => (
                  <span
                    key={sc}
                    className="px-2 py-0.5 text-[11px] font-mono rounded bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-default)]"
                  >
                    {sc}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </RightDrawer>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title={lang === 'it' ? 'Revoca chiave API' : 'Revoke API Key'}
        description={
          revokeTarget
            ? lang === 'it'
              ? `Revocare la chiave "${revokeTarget.name}" (${revokeTarget.keyPrefix}...)? Tutte le integrazioni che utilizzano questo token verranno bloccate immediatamente.`
              : `Revoke API key "${revokeTarget.name}" (${revokeTarget.keyPrefix}...)? Any integration using this token will immediately lose access.`
            : ''
        }
        confirmLabel={t.apiKeys.revoke}
        cancelLabel={t.common.cancel}
        danger
        busy={revoking}
        onConfirm={handleConfirmRevoke}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}
