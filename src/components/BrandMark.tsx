
interface BrandMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_MAP: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'w-6 h-6',
  sm: 'w-7 h-7',
  md: 'w-10 h-10',
  lg: 'w-12 h-12',
  xl: 'w-16 h-16',
};

/**
 * Official CronForge Login & Installer Emblem.
 * Single vector source of truth shared by the Login screen lockup,
 * Distribution preview, web favicon, and Windows/macOS/Linux installers.
 */
export function BrandMark({ size = 'md', className = '' }: BrandMarkProps) {
  const dim = SIZE_MAP[size];
  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 select-none ${dim} ${className}`}
      aria-label="CronForge"
    >
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full drop-shadow-xs"
      >
        <defs>
          <linearGradient id="cf-login-bg" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3B82F6" />
            <stop offset="100%" stopColor="#1D4ED8" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#cf-login-bg)" />
        <rect
          x="3"
          y="3"
          width="58"
          height="58"
          rx="14"
          stroke="#93C5FD"
          strokeOpacity="0.35"
          strokeWidth="2"
        />
        {/* Open precision cron ring (C-arc) */}
        <path
          d="M44.5 21.5A16 16 0 1 0 44.5 42.5"
          stroke="#FFFFFF"
          strokeWidth="4.6"
          strokeLinecap="round"
        />
        {/* Precision hands / execution ticks */}
        <path
          d="M32 22V32L39.5 36.5"
          stroke="#FFFFFF"
          strokeWidth="4.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Active scheduled sync pulse dot */}
        <circle cx="46" cy="32" r="3.6" fill="#34D399" />
      </svg>
    </span>
  );
}
