import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { RetentionPolicy, RetentionPruneReport } from '../../types';
import { SectionCard } from '../ui/PageHeader';
import { formatDateTime } from '../ui/StatusText';
import { useToast } from '../ui/ToastContext';

export function RetentionPolicyPanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [policy, setPolicy] = useState<RetentionPolicy | null>(null);
  const [lastReport, setLastReport] = useState<RetentionPruneReport | null>(null);
  const [pruning, setPruning] = useState(false);

  const loadRetention = useCallback(async () => {
    try {
      const res = await apiRequest<{ policy: RetentionPolicy; lastReport: RetentionPruneReport | null }>(
        '/api/v1/security/retention'
      );
      setPolicy(res.policy);
      setLastReport(res.lastReport);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load retention policy');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadRetention();
  }, [loadRetention]);

  const handleSave = async () => {
    if (!policy) return;
    try {
      const res = await apiRequest<{ policy: RetentionPolicy; lastReport: RetentionPruneReport | null }>(
        '/api/v1/security/retention',
        { method: 'PUT', body: policy }
      );
      setPolicy(res.policy);
      pushToast('success', lang === 'it' ? 'Politica di retention salvata' : 'Retention policy saved');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save retention policy');
    }
  };

  const handlePruneNow = async () => {
    setPruning(true);
    try {
      const report = await apiRequest<RetentionPruneReport>('/api/v1/security/retention/prune', { method: 'POST' });
      setLastReport(report);
      pushToast(
        'success',
        lang === 'it'
          ? `Pulizia completata: ${report.totalPruned} record rimossi`
          : `Prune complete: ${report.totalPruned} record(s) removed`
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Prune failed');
    } finally {
      setPruning(false);
    }
  };

  if (!policy) return null;

  return (
    <SectionCard
      title={lang === 'it' ? 'Retention Database & Pulizia Automatica a Batch' : 'Database Retention & Bounded Batch Pruning'}
      description={
        lang === 'it'
          ? 'Elimina automaticamente sessioni scadute, log e run terminati obsoleti preservando la DLQ aperta e la catena hash dell’Audit Log.'
          : 'Automatically prunes expired sessions, old logs, and terminal runs while preserving open DLQ items and the immutable Audit hash chain.'
      }
    >
      <div className="space-y-4 max-w-3xl">
        <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
          <input
            type="checkbox"
            checked={policy.enabled}
            onChange={(e) => setPolicy({ ...policy, enabled: e.target.checked })}
            className="accent-[var(--accent-primary)]"
          />
          {lang === 'it' ? 'Abilita pulizia automatica periodica (ogni 6 ore)' : 'Enable scheduled automatic pruning (every 6 hours)'}
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[var(--text-secondary)] mb-1">Run Logs (days)</label>
            <input
              type="number"
              min={1}
              max={3650}
              value={policy.runLogsDays}
              onChange={(e) => setPolicy({ ...policy, runLogsDays: Number(e.target.value) })}
              className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-[var(--text-secondary)] mb-1">Job Runs (days)</label>
            <input
              type="number"
              min={1}
              max={3650}
              value={policy.jobRunsDays}
              onChange={(e) => setPolicy({ ...policy, jobRunsDays: Number(e.target.value) })}
              className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-[var(--text-secondary)] mb-1">Webhook Deliveries (days)</label>
            <input
              type="number"
              min={1}
              max={3650}
              value={policy.webhookDeliveriesDays}
              onChange={(e) => setPolicy({ ...policy, webhookDeliveriesDays: Number(e.target.value) })}
              className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-[var(--text-secondary)] mb-1">Sweep Interval (min)</label>
            <input
              type="number"
              min={5}
              max={1440}
              value={policy.sweepIntervalMinutes}
              onChange={(e) => setPolicy({ ...policy, sweepIntervalMinutes: Number(e.target.value) })}
              className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
        </div>

        {lastReport && (
          <div className="px-3 py-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
            Last prune ({formatDateTime(lastReport.ranAt, lang)} · total={lastReport.totalPruned}): sessions=
            {lastReport.prunedSessions}, logs={lastReport.prunedRunLogs}, runs={lastReport.prunedJobRuns},
            webhooks={lastReport.prunedWebhookDeliveries}, tokens={lastReport.prunedEnrollmentTokens}
          </div>
        )}

        {canWrite && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer"
            >
              {lang === 'it' ? 'Salva Policy' : 'Save Policy'}
            </button>
            <button
              type="button"
              disabled={pruning}
              onClick={() => void handlePruneNow()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {pruning
                ? lang === 'it'
                  ? 'Pulizia in corso...'
                  : 'Pruning...'
                : lang === 'it'
                  ? 'Esegui Pulizia Ora'
                  : 'Run Prune Now'}
            </button>
          </div>
        )}
      </div>
    </SectionCard>
  );
}
