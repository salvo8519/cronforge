import { BrandMark } from '../BrandMark';

interface BrandLogoProps {
  variant?: 'lockup' | 'wordmark';
  compact?: boolean;
}

export function BrandLogo({ variant = 'wordmark', compact = false }: BrandLogoProps) {
  // Sidebar header: bicromatic wordmark only (no icon)
  if (variant === 'wordmark') {
    if (compact) {
      return (
        <span className="font-display text-[19px] font-bold tracking-tight select-none whitespace-nowrap">
          <span className="text-[#0f172a] dark:text-[#f1f5f9]">C</span>
          <span className="text-blue-700 dark:text-blue-400">F</span>
        </span>
      );
    }
    return (
      <span className="font-display text-[19px] font-bold tracking-tight select-none whitespace-nowrap">
        <span className="text-[#0f172a] dark:text-[#f1f5f9]">Cron</span>
        <span className="text-blue-700 dark:text-blue-400">Forge</span>
      </span>
    );
  }

  // Lockup variant (used exclusively on Login screen with the CronForge icon)
  return (
    <div className="inline-flex items-center gap-3 select-none">
      <BrandMark size="md" />
      <div className="flex flex-col text-left">
        <span className="font-display text-2xl font-bold tracking-tight leading-none">
          <span className="text-[#0f172a] dark:text-[#f1f5f9]">Cron</span>
          <span className="text-blue-700 dark:text-blue-400">Forge</span>
        </span>
      </div>
    </div>
  );
}
