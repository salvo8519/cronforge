import React from 'react';

export type StateBannerTone = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

export interface StateBannerProps {
  tone?: StateBannerTone;
  title?: string;
  message: string;
  action?: React.ReactNode;
  className?: string;
}

const TONE_STYLES: Record<StateBannerTone, string> = {
  info: 'border-blue-500/30 bg-blue-500/10 text-blue-900 dark:text-blue-200',
  success: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200',
  warning: 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200',
  danger: 'border-rose-500/30 bg-rose-500/10 text-rose-900 dark:text-rose-200',
  neutral: 'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-primary)]',
};

/**
 * Clean inline status banner for info, warning, error, success, and empty states.
 */
export function StateBanner({
  tone = 'neutral',
  title,
  message,
  action,
  className = '',
}: StateBannerProps) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`rounded-lg border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 ${TONE_STYLES[tone]} ${className}`}
    >
      <div className="min-w-0 space-y-0.5">
        {title && <div className="text-xs font-semibold">{title}</div>}
        <p className="text-xs leading-relaxed opacity-90">{message}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
