import { CheckCircle2, Clock, PauseCircle, PlayCircle, XCircle, OctagonX } from 'lucide-react';
import { useI18n } from '../../i18n/translations';

export function StatusLabel({ status }: { status: string | null | undefined }) {
  const { t } = useI18n();
  if (!status) {
    return <span className="text-xs text-[var(--text-muted)]">—</span>;
  }

  const normalized = status.toUpperCase();
  if (normalized === 'ACTIVE' || normalized === 'SUCCESS') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>{normalized === 'ACTIVE' ? t.common.active : t.common.success}</span>
      </span>
    );
  }
  if (normalized === 'RUNNING') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-primary)] whitespace-nowrap">
        <PlayCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{t.common.running}</span>
      </span>
    );
  }
  if (normalized === 'PAUSED' || normalized === 'QUEUED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap">
        <PauseCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{normalized === 'PAUSED' ? t.common.paused : t.common.queued}</span>
      </span>
    );
  }
  if (normalized === 'TIMEOUT') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <Clock className="w-3.5 h-3.5 shrink-0" />
        <span>{t.common.timeout}</span>
      </span>
    );
  }
  if (normalized === 'KILLED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <OctagonX className="w-3.5 h-3.5 shrink-0" />
        <span>{t.common.killed}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 whitespace-nowrap">
      <XCircle className="w-3.5 h-3.5 shrink-0" />
      <span>{normalized === 'FAILING' ? t.common.failing : t.common.failed}</span>
    </span>
  );
}

export function formatDateTime(iso: string | null | undefined, lang: 'it' | 'en' = 'it'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'it' ? 'it-IT' : 'en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d);
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}
