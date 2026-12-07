import { useCallback, useEffect, useState } from 'react';
import { Copy, Plus } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { WebhookDeliveryItem, WebhookItem } from '../types';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { PageHeader, SectionCard } from '../components/ui/PageHeader';
import { DetailInspector, RightDrawer, RowActionMenu } from '../components/ui/RightDrawer';
import { formatDateTime } from '../components/ui/StatusText';
import { useToast } from '../components/ui/ToastContext';

interface WebhooksResponse {
  availableEvents: string[];
  webhooks: WebhookItem[];
  deliveries: WebhookDeliveryItem[];
}

export function WebhooksPage({ canWrite }: { canWrite: boolean }) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [data, setData] = useState<WebhooksResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [createdSecretOnce, setCreatedSecretOnce] = useState<string | null>(null);
  const [inspectWebhook, setInspectWebhook] = useState<WebhookItem | null>(null);
  const [inspectDelivery, setInspectDelivery] = useState<WebhookDeliveryItem | null>(null);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<string[]>(['job.failed', 'job.timeout', 'job.recovered']);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<WebhooksResponse>('/api/v1/webhooks');
      setData(res);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load webhooks');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async () => {
    try {
      const res = await apiRequest<{ signingSecretOnce: string }>('/api/v1/webhooks', {
        method: 'POST',
        body: { name, url, events: selectedEvents },
      });
      setCreatedSecretOnce(res.signingSecretOnce);
      setDrawerOpen(false);
      setName('');
      setUrl('');
      pushToast('success', 'Webhook created & signed secret encrypted');
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to create webhook');
    }
  };

  const handleTest = async (wh: WebhookItem) => {
    try {
      const delivery = await apiRequest<WebhookDeliveryItem>(`/api/v1/webhooks/${wh.id}/test`, { method: 'POST' });
      pushToast(
        delivery.success ? 'success' : 'info',
        `Test delivery ${delivery.success ? 'HTTP ' + delivery.statusCode : delivery.responsePreview}`
      );
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Test webhook failed');
    }
  };

  const handleDelete = async (wh: WebhookItem) => {
    try {
      await apiRequest(`/api/v1/webhooks/${wh.id}`, { method: 'DELETE' });
      pushToast('info', `Deleted webhook ${wh.name}`);
      await loadData();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const webhookCols: DataTableColumn<WebhookItem>[] = [
    {
      key: 'name',
      header: 'Endpoint',
      render: (w) => (
        <div>
          <div className="font-medium text-[var(--text-primary)]">{w.name}</div>
          <div className="font-mono text-[11px] text-[var(--text-muted)] break-all">{w.url}</div>
        </div>
      ),
    },
    {
      key: 'events',
      header: t.webhooks.events,
      render: (w) => <span className="font-mono text-xs text-[var(--text-secondary)]">{w.events.join(' · ')}</span>,
    },
    {
      key: 'signing',
      header: 'HMAC-SHA256',
      render: (w) => <span className="font-mono text-xs text-[var(--text-muted)]">KMS v{w.kmsKeyVersion} · {w.maskedSecret}</span>,
    },
    {
      key: 'actions',
      header: t.common.actions,
      align: 'right',
      render: (w) =>
        canWrite ? (
          <RowActionMenu
            actions={[
              { label: t.webhooks.testWebhook, onClick: () => void handleTest(w) },
              { label: t.common.delete, onClick: () => void handleDelete(w), danger: true },
            ]}
          />
        ) : null,
    },
  ];

  const deliveryCols: DataTableColumn<WebhookDeliveryItem>[] = [
    {
      key: 'event',
      header: 'Event',
      render: (d) => <span className="font-mono text-xs font-medium">{d.event}</span>,
    },
    {
      key: 'result',
      header: 'HTTP Result',
      render: (d) => (
        <div className="font-mono text-xs">
          <div className={d.success ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}>
            {d.statusCode ? `HTTP ${d.statusCode}` : 'Blocked / Unreachable'}
          </div>
          {!d.success && d.nextRetryAt && (
            <div className="text-[11px] text-amber-700 dark:text-amber-400 tabular-nums">
              retry {formatDateTime(d.nextRetryAt, lang)}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'attempts',
      header: lang === 'it' ? 'Tentativi' : 'Attempts',
      render: (d) => (
        <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
          {d.attemptCount ?? 1} / {d.maxAttempts ?? 5}
        </span>
      ),
    },
    {
      key: 'sig',
      header: 'X-CronForge-Signature',
      render: (d) => <span className="font-mono text-[11px] text-[var(--text-muted)]">{d.signatureHeader.slice(0, 34)}…</span>,
    },
    {
      key: 'resp',
      header: 'Response',
      render: (d) => <span className="text-xs text-[var(--text-secondary)] truncate block max-w-xs">{d.responsePreview || '—'}</span>,
    },
    {
      key: 'ts',
      header: 'Delivered At',
      align: 'right',
      render: (d) => <span className="font-mono text-xs tabular-nums">{formatDateTime(d.createdAt, lang)}</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.webhooks.title}
        subtitle={t.webhooks.subtitle}
        actions={
          canWrite && (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.webhooks.newWebhook}
            </button>
          )
        }
      />

      {createdSecretOnce && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              {t.webhooks.signingSecretOnce}
            </div>
            <div className="mt-1 font-mono text-xs text-[var(--text-primary)] break-all">{createdSecretOnce}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(createdSecretOnce);
              pushToast('info', t.common.copied);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-[var(--border-default)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />
            {t.common.copy}
          </button>
        </div>
      )}

      <SectionCard noPadding>
        <DataTable
          columns={webhookCols}
          rows={data?.webhooks ?? []}
          rowKey={(w) => w.id}
          loading={loading}
          emptyMessage={t.common.noData}
          onRowClick={(w) => setInspectWebhook(w)}
        />
      </SectionCard>

      <SectionCard title={t.webhooks.deliveries} noPadding>
        <DataTable
          columns={deliveryCols}
          rows={data?.deliveries ?? []}
          rowKey={(d) => d.id}
          emptyMessage={t.common.noData}
          onRowClick={(d) => setInspectDelivery(d)}
        />
      </SectionCard>

      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t.webhooks.newWebhook}
        footer={
          <>
            <button type="button" onClick={() => setDrawerOpen(false)} className="px-3.5 py-2 text-xs rounded-md border border-[var(--border-default)] cursor-pointer">
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={!name.trim() || !url.trim() || selectedEvents.length === 0}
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
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="PagerDuty Incident Bridge"
              className="w-full px-3 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">{t.webhooks.endpointUrl}</label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://hooks.example.com/cronforge"
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">{t.webhooks.events}</label>
            <div className="grid grid-cols-2 gap-2">
              {(data?.availableEvents ?? []).map((ev) => {
                const checked = selectedEvents.includes(ev);
                return (
                  <label key={ev} className="flex items-center gap-2 text-xs font-mono cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedEvents((prev) => (checked ? prev.filter((x) => x !== ev) : [...prev, ev]))
                      }
                      className="accent-[var(--accent-primary)]"
                    />
                    {ev}
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </RightDrawer>

      {/* Read-Only Webhook Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectWebhook)}
        onClose={() => setInspectWebhook(null)}
        widthClass="max-w-lg"
        title={inspectWebhook ? inspectWebhook.name : ''}
        subtitle={lang === 'it' ? 'Dettaglio webhook in sola lettura' : 'Read-only webhook detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectWebhook(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectWebhook && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'ID', value: inspectWebhook.id, mono: true },
                { label: t.common.status, value: inspectWebhook.enabled ? t.common.active : t.common.paused },
                { label: t.webhooks.endpointUrl, value: inspectWebhook.url, mono: true },
                { label: 'HMAC-SHA256', value: `KMS v${inspectWebhook.kmsKeyVersion} · ${inspectWebhook.maskedSecret}`, mono: true },
                { label: lang === 'it' ? 'Creato il' : 'Created at', value: formatDateTime(inspectWebhook.createdAt, lang), mono: true },
                { label: lang === 'it' ? 'Aggiornato il' : 'Updated at', value: formatDateTime(inspectWebhook.updatedAt, lang), mono: true },
              ]}
            />
            <div>
              <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">{t.webhooks.events}</div>
              <div className="flex flex-wrap gap-1.5">
                {inspectWebhook.events.map((ev) => (
                  <span
                    key={ev}
                    className="px-2 py-0.5 text-[11px] font-mono rounded bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-default)]"
                  >
                    {ev}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </RightDrawer>

      {/* Read-Only Webhook Delivery Detail Drawer */}
      <RightDrawer
        open={Boolean(inspectDelivery)}
        onClose={() => setInspectDelivery(null)}
        widthClass="max-w-lg"
        title={inspectDelivery ? inspectDelivery.event : ''}
        subtitle={lang === 'it' ? 'Dettaglio consegna in sola lettura' : 'Read-only delivery detail'}
        footer={
          <button
            type="button"
            onClick={() => setInspectDelivery(null)}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {t.common.close}
          </button>
        }
      >
        {inspectDelivery && (
          <div className="space-y-4">
            <DetailInspector
              items={[
                { label: 'Delivery ID', value: inspectDelivery.id, mono: true },
                { label: 'Webhook ID', value: inspectDelivery.webhookId, mono: true },
                { label: lang === 'it' ? 'Evento' : 'Event', value: inspectDelivery.event, mono: true },
                {
                  label: lang === 'it' ? 'Esito HTTP' : 'HTTP Result',
                  value: inspectDelivery.statusCode
                    ? `HTTP ${inspectDelivery.statusCode} (${inspectDelivery.success ? 'OK' : 'Error'})`
                    : 'Blocked / Unreachable',
                  mono: true,
                },
                { label: lang === 'it' ? 'Durata' : 'Duration', value: `${inspectDelivery.durationMs} ms`, mono: true },
                {
                  label: lang === 'it' ? 'Tentativi' : 'Attempts',
                  value: `${inspectDelivery.attemptCount ?? 1} / ${inspectDelivery.maxAttempts ?? 1}`,
                  mono: true,
                },
                { label: lang === 'it' ? 'Prossimo retry' : 'Next retry', value: formatDateTime(inspectDelivery.nextRetryAt ?? null, lang), mono: true },
                { label: lang === 'it' ? 'Data' : 'Timestamp', value: formatDateTime(inspectDelivery.createdAt, lang), mono: true },
                { label: 'Signature Header', value: inspectDelivery.signatureHeader || '—', mono: true },
              ]}
            />
            <div>
              <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {lang === 'it' ? 'Risposta ricevuta' : 'Response preview'}
              </div>
              <pre className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-default)] text-xs font-mono text-[var(--text-primary)] overflow-x-auto whitespace-pre-wrap break-all">
                {inspectDelivery.responsePreview || '—'}
              </pre>
            </div>
          </div>
        )}
      </RightDrawer>
    </div>
  );
}
