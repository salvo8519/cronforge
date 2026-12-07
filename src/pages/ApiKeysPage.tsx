import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Copy, FileJson, Plus, ShieldOff } from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { ApiKeyItem, RateLimitTier } from '../types';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { AccessStateCard, PageHeader, SectionCard, type PageLoadError } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

const KEY_SCOPES = ['jobs:read', 'jobs:write', 'jobs:run', 'runs:read', 'runs:kill', 'secrets:read', 'audit:read'];

export function ApiKeysPage({ canWrite }: { canWrite: boolean }) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<PageLoadError | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rawKeyOnce, setRawKeyOnce] = useState<string | null>(null);
  const [openApiPreview, setOpenApiPreview] = useState<string | null>(null);
  const [inspectKey, setInspectKey] = useState<ApiKeyItem | null>(null);

  const [name, setName] = useState('');
  const [tier, setTier] = useState<RateLimitTier>('standard');
  const [scopes, setScopes] = useState<string[]>(['jobs:read', 'jobs:run', 'runs:read']);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiRequest<ApiKeyItem[]>('/api/v1/api-keys');
      setKeys(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load API keys';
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
    void loadKeys();
  }, [loadKeys]);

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
      pushToast('error', err instanceof Error ? err.message : lang === 'it' ? 'Creazione chiave API non riuscita' : 'Failed to create API key');
    }
  };

  const handleRevoke = async (item: ApiKeyItem) => {
    try {
      await apiRequest(`/api/v1/api-keys/${item.id}/revoke`, { method: 'POST' });
      pushToast('info', lang === 'it' ? `Chiave revocata: ${item.name}` : `Revoked ${item.name}`);
      await loadKeys();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : lang === 'it' ? 'Revoca non riuscita' : 'Revoke failed');
    }
  };

  const inspectOpenApi = async () => {
    try {
      const resp = await fetch(`/api/v1/openapi.json?lang=${lang}`, { credentials: 'include' });
      const json = await resp.json();
      setOpenApiPreview(JSON.stringify(json, null, 2));
    } catch {
      pushToast('error', lang === 'it' ? 'Caricamento specifica OpenAPI 3.1 non riuscito' : 'Failed to load OpenAPI 3.1 schema');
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
        <span className={`text-xs font-medium ${k.revoked ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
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
              void handleRevoke(k);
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
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">{t.apiKeys.rawKeyNotice}</div>
            <div className="mt-1 font-mono text-xs text-[var(--text-primary)] break-all">{rawKeyOnce}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(rawKeyOnce);
              pushToast('info', t.common.copied);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-[var(--border-default)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />
            {t.common.copy}
          </button>
        </div>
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
            <button type="button" onClick={() => setDrawerOpen(false)} className="px-3.5 py-2 text-xs rounded-md border border-[var(--border-default)] cursor-pointer">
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
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              {lang === 'it' ? 'Nome chiave' : 'Key Name'}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={lang === 'it' ? 'es. Integrazione ERP / CI' : 'CI Deployment Trigger'}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.apiKeys.tier}</label>
            <select
              value={tier}
              onChange={(e) => setTier(e.target.value as RateLimitTier)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            >
              <option value="standard">standard (120 req/min)</option>
              <option value="elevated">elevated (600 req/min)</option>
              <option value="enterprise">enterprise (2400 req/min)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">{t.apiKeys.scopes}</label>
            <div className="grid grid-cols-2 gap-2">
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
          </div>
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
    </div>
  );
}
