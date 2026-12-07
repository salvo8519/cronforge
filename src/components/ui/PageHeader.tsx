import React from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}

export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-5 border-b border-[var(--border-divider)]">
      <div className="min-w-0">
        <h1 className="font-display text-xl font-semibold tracking-tight text-[var(--text-primary)] leading-snug">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1 text-[13px] text-[var(--text-secondary)] leading-relaxed max-w-3xl">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0 flex-wrap">{actions}</div>}
    </div>
  );
}

interface SectionCardProps {
  title?: string;
  description?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
  noPadding?: boolean;
  className?: string;
}

export function SectionCard({
  title,
  description,
  headerRight,
  children,
  noPadding = false,
  className = '',
}: SectionCardProps) {
  return (
    <section
      className={`rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] ${className}`}
    >
      {(title || headerRight) && (
        <div className="px-4 py-3 border-b border-[var(--border-divider)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)] truncate">
                {title}
              </h2>
            )}
            {description && (
              <p className="text-xs text-[var(--text-muted)] mt-0.5">{description}</p>
            )}
          </div>
          {headerRight && <div className="flex items-center gap-2 shrink-0">{headerRight}</div>}
        </div>
      )}
      <div className={noPadding ? '' : 'p-4'}>{children}</div>
    </section>
  );
}

interface StatCardProps {
  label: string;
  value: string | number;
  sublabel?: string;
  tone?: 'default' | 'success' | 'danger' | 'accent';
}

export function StatCard({ label, value, sublabel, tone = 'default' }: StatCardProps) {
  const valueColor =
    tone === 'success'
      ? 'text-emerald-700 dark:text-emerald-400'
      : tone === 'danger'
        ? 'text-rose-700 dark:text-rose-400'
        : tone === 'accent'
          ? 'text-[var(--accent-primary)]'
          : 'text-[var(--text-primary)]';

  return (
    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5">
      <div className="text-xs font-medium text-[var(--text-secondary)]">{label}</div>
      <div className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums tracking-tight ${valueColor}`}>
        {value}
      </div>
      {sublabel && <div className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">{sublabel}</div>}
    </div>
  );
}

export interface PageLoadError {
  status?: number;
  code?: string;
  message: string;
}

interface AccessStateCardProps {
  error: PageLoadError;
  lang: 'it' | 'en';
  requiredPermission?: string;
  onRetry?: () => void;
}

export function AccessStateCard({ error, lang, requiredPermission, onRetry }: AccessStateCardProps) {
  const isForbidden = error.status === 403 || error.code === 'FORBIDDEN';
  const isUnauthorized = error.status === 401 || error.code === 'UNAUTHORIZED';

  const title = isForbidden
    ? lang === 'it'
      ? 'Accesso limitato dal ruolo'
      : 'Restricted by role'
    : isUnauthorized
      ? lang === 'it'
        ? 'Sessione scaduta o non valida'
        : 'Session expired or invalid'
      : lang === 'it'
        ? 'Impossibile caricare i dati della sezione'
        : 'Unable to load section data';

  const description = isForbidden
    ? lang === 'it'
      ? `Il ruolo corrente non dispone del permesso ${requiredPermission ?? 'richiesto'} per visualizzare questa sezione. Effettua il logout e accedi come Platform Admin o Security Auditor.`
      : `Your current role does not hold the ${requiredPermission ?? 'required'} permission to view this section. Sign out and sign in as Platform Admin or Security Auditor.`
    : isUnauthorized
      ? lang === 'it'
        ? 'La sessione corrente non è più attiva. Ricarica la pagina o effettua nuovamente il login.'
        : 'Your current session is no longer active. Reload the page or sign in again.'
      : error.message;

  return (
    <SectionCard>
      <div className="flex flex-col sm:flex-row sm:items-start gap-3.5 py-2">
        <div
          className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${
            isForbidden
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400'
          }`}
        >
          <ShieldAlert className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-sm font-semibold text-[var(--text-primary)]">{title}</div>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed max-w-2xl">{description}</p>
          {error.message && (isForbidden || isUnauthorized) && (
            <div className="font-mono text-[11px] text-[var(--text-muted)]">{error.message}</div>
          )}
          {onRetry && (
            <div className="pt-2">
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {lang === 'it' ? 'Riprova' : 'Retry'}
              </button>
            </div>
          )}
        </div>
      </div>
    </SectionCard>
  );
}
