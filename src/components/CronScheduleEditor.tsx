import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarOff,
  CheckCircle2,
  Clock,
  Plus,
  SlidersHorizontal,
  Terminal,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { BlackoutWindow, ConcurrencyPolicy, HolidayCalendarId, MisfirePolicy } from '../types';
import { formatDateTime } from './ui/StatusText';

export interface CronPreviewResult {
  valid: boolean;
  error?: string;
  nextRuns: string[];
  skippedSamples?: Array<{ timestamp: string; reasonIt: string; reasonEn: string }>;
  descriptionIt: string;
  descriptionEn: string;
}

export const SCHEDULE_TIMEZONES = [
  'Europe/Rome',
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'Asia/Tokyo',
];

const CRON_PRESETS = [
  { it: 'Ogni 5 min', en: 'Every 5m', expr: '*/5 * * * *' },
  { it: 'Ogni 15 min', en: 'Every 15m', expr: '*/15 * * * *' },
  { it: 'Ogni ora', en: 'Hourly', expr: '0 * * * *' },
  { it: 'Ogni giorno 02:00', en: 'Daily 02:00', expr: '0 2 * * *' },
  { it: 'Lun-Ven 08:30', en: 'Weekdays 08:30', expr: '30 8 * * 1-5' },
  { it: '1° del mese 03:00', en: 'Monthly 1st 03:00', expr: '0 3 1 * *' },
];

const WEEKDAYS_ORDERED = [
  { dow: 1, it: 'Lun', en: 'Mon' },
  { dow: 2, it: 'Mar', en: 'Tue' },
  { dow: 3, it: 'Mer', en: 'Wed' },
  { dow: 4, it: 'Gio', en: 'Thu' },
  { dow: 5, it: 'Ven', en: 'Fri' },
  { dow: 6, it: 'Sab', en: 'Sat' },
  { dow: 0, it: 'Dom', en: 'Sun' },
];

type VisualFreq = 'minutes' | 'hours' | 'daily' | 'weekly' | 'monthly';

interface VisualState {
  freq: VisualFreq;
  everyMinutes: number;
  everyHours: number;
  minute: number;
  hour: number;
  weekdays: number[];
  dayOfMonth: number;
  custom: boolean;
}

function parseCronToVisual(expr: string): VisualState {
  const parts = expr.trim().replace(/\s+/g, ' ').split(' ');
  const fallback: VisualState = {
    freq: 'minutes',
    everyMinutes: 15,
    everyHours: 1,
    minute: 0,
    hour: 8,
    weekdays: [1, 2, 3, 4, 5],
    dayOfMonth: 1,
    custom: true,
  };
  if (parts.length !== 5) return fallback;
  const [m, h, dom, mon, dow] = parts;
  if (mon !== '*') return fallback;

  // Every minute or */N minutes
  if ((m === '*' || /^\*\/\d+$/.test(m)) && h === '*' && dom === '*' && dow === '*') {
    const step = m === '*' ? 1 : Math.min(59, Math.max(1, Number.parseInt(m.slice(2), 10)));
    return { ...fallback, freq: 'minutes', everyMinutes: step, custom: false };
  }

  // Every hour or */N hours at :MM
  if (/^\d+$/.test(m) && (h === '*' || /^\*\/\d+$/.test(h)) && dom === '*' && dow === '*') {
    const min = Math.min(59, Math.max(0, Number.parseInt(m, 10)));
    const step = h === '*' ? 1 : Math.min(23, Math.max(1, Number.parseInt(h.slice(2), 10)));
    return { ...fallback, freq: 'hours', everyHours: step, minute: min, custom: false };
  }

  // Daily at HH:MM
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && dow === '*') {
    return {
      ...fallback,
      freq: 'daily',
      minute: Math.min(59, Math.max(0, Number.parseInt(m, 10))),
      hour: Math.min(23, Math.max(0, Number.parseInt(h, 10))),
      custom: false,
    };
  }

  // Weekly on specific weekdays at HH:MM
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && /^[0-7,\-]+$/.test(dow)) {
    const days = new Set<number>();
    for (const seg of dow.split(',')) {
      if (seg.includes('-')) {
        const [a, b] = seg.split('-').map((x) => Number.parseInt(x, 10));
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) return fallback;
        for (let d = a; d <= b; d += 1) days.add(d === 7 ? 0 : d);
      } else {
        const d = Number.parseInt(seg, 10);
        if (!Number.isInteger(d)) return fallback;
        days.add(d === 7 ? 0 : d);
      }
    }
    if (days.size > 0) {
      return {
        ...fallback,
        freq: 'weekly',
        minute: Math.min(59, Math.max(0, Number.parseInt(m, 10))),
        hour: Math.min(23, Math.max(0, Number.parseInt(h, 10))),
        weekdays: Array.from(days),
        custom: false,
      };
    }
  }

  // Monthly on day D at HH:MM
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && /^\d+$/.test(dom) && dow === '*') {
    const d = Math.min(31, Math.max(1, Number.parseInt(dom, 10)));
    return {
      ...fallback,
      freq: 'monthly',
      minute: Math.min(59, Math.max(0, Number.parseInt(m, 10))),
      hour: Math.min(23, Math.max(0, Number.parseInt(h, 10))),
      dayOfMonth: d,
      custom: false,
    };
  }

  return fallback;
}

function buildCronFromVisual(v: VisualState): string {
  const m = Math.min(59, Math.max(0, v.minute));
  const h = Math.min(23, Math.max(0, v.hour));
  if (v.freq === 'minutes') {
    const step = Math.min(59, Math.max(1, v.everyMinutes));
    return step === 1 ? '* * * * *' : `*/${step} * * * *`;
  }
  if (v.freq === 'hours') {
    const step = Math.min(23, Math.max(1, v.everyHours));
    return step === 1 ? `${m} * * * *` : `${m} */${step} * * *`;
  }
  if (v.freq === 'daily') {
    return `${m} ${h} * * *`;
  }
  if (v.freq === 'weekly') {
    const sorted = Array.from(new Set(v.weekdays.length > 0 ? v.weekdays : [1])).sort((a, b) => a - b);
    const isMonFri =
      sorted.length === 5 &&
      sorted[0] === 1 &&
      sorted[1] === 2 &&
      sorted[2] === 3 &&
      sorted[3] === 4 &&
      sorted[4] === 5;
    const dowExpr = isMonFri ? '1-5' : sorted.join(',');
    return `${m} ${h} * * ${dowExpr}`;
  }
  const dom = Math.min(31, Math.max(1, v.dayOfMonth));
  return `${m} ${h} ${dom} * *`;
}

export function describeCronHuman(expr: string, lang: 'it' | 'en'): string {
  const v = parseCronToVisual(expr);
  const hh = String(v.hour).padStart(2, '0');
  const mm = String(v.minute).padStart(2, '0');
  if (v.custom) {
    return lang === 'it' ? 'Pianificazione personalizzata' : 'Custom schedule';
  }
  if (v.freq === 'minutes') {
    if (v.everyMinutes === 1) return lang === 'it' ? 'Ogni minuto' : 'Every minute';
    return lang === 'it' ? `Ogni ${v.everyMinutes} minuti` : `Every ${v.everyMinutes} minutes`;
  }
  if (v.freq === 'hours') {
    if (v.everyHours === 1) {
      return lang === 'it' ? `Ogni ora (al :${mm})` : `Every hour (at :${mm})`;
    }
    return lang === 'it' ? `Ogni ${v.everyHours} ore (al :${mm})` : `Every ${v.everyHours} hours (at :${mm})`;
  }
  if (v.freq === 'daily') {
    return lang === 'it' ? `Ogni giorno alle ${hh}:${mm}` : `Every day at ${hh}:${mm}`;
  }
  if (v.freq === 'weekly') {
    const sorted = Array.from(new Set(v.weekdays)).sort((a, b) => a - b);
    const isMonFri =
      sorted.length === 5 &&
      sorted[0] === 1 &&
      sorted[1] === 2 &&
      sorted[2] === 3 &&
      sorted[3] === 4 &&
      sorted[4] === 5;
    if (isMonFri) {
      return lang === 'it' ? `Lun–Ven alle ${hh}:${mm}` : `Mon–Fri at ${hh}:${mm}`;
    }
    const dayLabels =
      lang === 'it' ? ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const ordered = [1, 2, 3, 4, 5, 6, 0].filter((d) => sorted.includes(d));
    const names = ordered.map((d) => dayLabels[d]).join(', ');
    return lang === 'it' ? `${names} alle ${hh}:${mm}` : `${names} at ${hh}:${mm}`;
  }
  return lang === 'it'
    ? `Ogni mese il giorno ${v.dayOfMonth} alle ${hh}:${mm}`
    : `Monthly on day ${v.dayOfMonth} at ${hh}:${mm}`;
}

export function formatConcurrencyLabel(policy: ConcurrencyPolicy, lang: 'it' | 'en'): string {
  if (policy === 'ALLOW') return lang === 'it' ? 'Anche in parallelo' : 'Allow parallel runs';
  if (policy === 'REPLACE') return lang === 'it' ? 'Sostituisce run in corso' : 'Replace running job';
  return lang === 'it' ? 'Senza sovrapposizioni' : 'No overlapping runs';
}

export function formatMisfireShortLabel(policy: MisfirePolicy, lang: 'it' | 'en'): string {
  if (policy === 'RUN_ONCE') return lang === 'it' ? 'Se perso: recupera 1 volta' : 'If missed: run once';
  if (policy === 'CATCH_UP') return lang === 'it' ? 'Se perso: recupera fino a 5' : 'If missed: catch up (max 5)';
  return lang === 'it' ? 'Se perso: salta' : 'If missed: skip';
}

export function formatRelativeNextRun(iso: string | null | undefined, lang: 'it' | 'en'): string {
  if (!iso) return lang === 'it' ? 'Non pianificato' : 'Not scheduled';
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs)) return '—';
  if (diffMs <= 0) return lang === 'it' ? 'In partenza' : 'Due now';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 1) return lang === 'it' ? 'tra < 1 min' : 'in < 1 min';
  if (mins < 60) return lang === 'it' ? `tra ${mins} min` : `in ${mins} min`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    if (remMins === 0) return lang === 'it' ? `tra ${hours} ${hours === 1 ? 'ora' : 'ore'}` : `in ${hours}h`;
    return lang === 'it' ? `tra ${hours}h ${remMins}m` : `in ${hours}h ${remMins}m`;
  }
  const days = Math.floor(hours / 24);
  return lang === 'it' ? `tra ${days} ${days === 1 ? 'giorno' : 'giorni'}` : `in ${days} ${days === 1 ? 'day' : 'days'}`;
}

export function formatMisfirePolicyLabel(policy: MisfirePolicy, lang: 'it' | 'en'): string {
  if (policy === 'RUN_ONCE') return lang === 'it' ? 'Esegui una volta al rientro' : 'Run once on recovery';
  if (policy === 'CATCH_UP') return lang === 'it' ? 'Recupera run saltati (max 5)' : 'Catch up missed (max 5)';
  return lang === 'it' ? 'Salta i run persi' : 'Skip missed runs';
}

export function formatHolidayCalendarLabel(cal: HolidayCalendarId, lang: 'it' | 'en'): string {
  if (cal === 'IT') return lang === 'it' ? 'Festivi Italia (IT)' : 'Italy holidays (IT)';
  if (cal === 'EU') return lang === 'it' ? 'Festivi Europa (EU)' : 'Europe holidays (EU)';
  if (cal === 'US') return lang === 'it' ? 'Festivi Stati Uniti (US)' : 'US federal holidays (US)';
  return lang === 'it' ? 'Nessun calendario festivi' : 'No holiday calendar';
}

export function formatBlackoutSummary(w: BlackoutWindow, lang: 'it' | 'en'): string {
  if (w.type === 'date') return `${w.label} (${w.date ?? '—'})`;
  if (w.type === 'date_range') return `${w.label} (${w.startDate ?? '—'} → ${w.endDate ?? '—'})`;
  if (w.type === 'daily_window') return `${w.label} (${w.startTime ?? '—'}–${w.endTime ?? '—'})`;
  const labels = lang === 'it' ? ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = (w.weekdays ?? []).map((d) => labels[d] ?? String(d)).join(', ');
  return `${w.label} (${days || '—'})`;
}

interface CronScheduleEditorProps {
  lang: 'it' | 'en';
  cronExpression: string;
  onCronChange: (expr: string) => void;
  timezone: string;
  onTimezoneChange: (tz: string) => void;
  misfirePolicy: MisfirePolicy;
  onMisfirePolicyChange: (policy: MisfirePolicy) => void;
  misfireGraceSec: number;
  onMisfireGraceSecChange: (sec: number) => void;
  holidayCalendar: HolidayCalendarId;
  onHolidayCalendarChange: (cal: HolidayCalendarId) => void;
  blackoutWindows: BlackoutWindow[];
  onBlackoutWindowsChange: (windows: BlackoutWindow[]) => void;
  showPreview?: boolean;
  onPreviewChange?: (preview: CronPreviewResult | null) => void;
  compact?: boolean;
}

export function CronScheduleEditor({
  lang,
  cronExpression,
  onCronChange,
  timezone,
  onTimezoneChange,
  misfirePolicy,
  onMisfirePolicyChange,
  misfireGraceSec,
  onMisfireGraceSecChange,
  holidayCalendar,
  onHolidayCalendarChange,
  blackoutWindows,
  onBlackoutWindowsChange,
  showPreview = true,
  onPreviewChange,
  compact = false,
}: CronScheduleEditorProps) {
  const parsedVisual = useMemo(() => parseCronToVisual(cronExpression), [cronExpression]);
  const [mode, setMode] = useState<'visual' | 'manual'>(() => (parsedVisual.custom ? 'manual' : 'visual'));
  const [visual, setVisual] = useState<VisualState>(parsedVisual);
  const [preview, setPreview] = useState<CronPreviewResult | null>(null);

  // Add-blackout mini form state
  const [addingBlackout, setAddingBlackout] = useState(false);
  const [bwType, setBwType] = useState<BlackoutWindow['type']>('date_range');
  const [bwLabel, setBwLabel] = useState('');
  const [bwDate, setBwDate] = useState('2026-12-25');
  const [bwStartDate, setBwStartDate] = useState('2026-08-10');
  const [bwEndDate, setBwEndDate] = useState('2026-08-20');
  const [bwStartTime, setBwStartTime] = useState('01:00');
  const [bwEndTime, setBwEndTime] = useState('04:00');
  const [bwWeekdays, setBwWeekdays] = useState<number[]>([0, 6]);

  // Keep visual state synced when external cronExpression changes (e.g., selecting a different job)
  useEffect(() => {
    setVisual(parseCronToVisual(cronExpression));
  }, [cronExpression]);

  // Live backend preview (respecting holidays & blackout windows)
  useEffect(() => {
    if (!showPreview && !onPreviewChange) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await apiRequest<CronPreviewResult>('/api/v1/cron/preview', {
          method: 'POST',
          body: {
            expression: cronExpression,
            timezone,
            count: 5,
            holidayCalendar,
            blackoutWindows,
          },
        });
        if (!cancelled) {
          setPreview(res);
          onPreviewChange?.(res);
        }
      } catch {
        if (!cancelled) {
          setPreview(null);
          onPreviewChange?.(null);
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cronExpression, timezone, holidayCalendar, blackoutWindows, showPreview, onPreviewChange]);

  const updateVisual = (patch: Partial<VisualState>) => {
    const next: VisualState = { ...visual, ...patch, custom: false };
    setVisual(next);
    onCronChange(buildCronFromVisual(next));
  };

  const toggleVisualWeekday = (dow: number) => {
    const exists = visual.weekdays.includes(dow);
    const nextDays = exists
      ? visual.weekdays.filter((d) => d !== dow)
      : [...visual.weekdays, dow];
    if (nextDays.length === 0) return;
    updateVisual({ freq: 'weekly', weekdays: nextDays });
  };

  const addBlackoutPreset = (preset: Omit<BlackoutWindow, 'id'>) => {
    const id = `bw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    onBlackoutWindowsChange([...blackoutWindows, { id, ...preset }]);
  };

  const handleAddCustomBlackout = () => {
    const fallbackLabel =
      bwType === 'date'
        ? lang === 'it'
          ? 'Giorno escluso'
          : 'Excluded date'
        : bwType === 'date_range'
          ? lang === 'it'
            ? 'Periodo escluso'
            : 'Blackout period'
          : bwType === 'daily_window'
            ? lang === 'it'
              ? 'Finestra manutenzione'
              : 'Maintenance window'
            : lang === 'it'
              ? 'Giorni esclusi'
              : 'Excluded weekdays';

    const label = bwLabel.trim() || fallbackLabel;
    const entry: BlackoutWindow = {
      id: `bw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label,
      type: bwType,
      ...(bwType === 'date' ? { date: bwDate } : {}),
      ...(bwType === 'date_range' ? { startDate: bwStartDate, endDate: bwEndDate } : {}),
      ...(bwType === 'daily_window' ? { startTime: bwStartTime, endTime: bwEndTime } : {}),
      ...(bwType === 'weekdays' ? { weekdays: bwWeekdays.length > 0 ? bwWeekdays : [0, 6] } : {}),
    };
    onBlackoutWindowsChange([...blackoutWindows, entry]);
    setBwLabel('');
    setAddingBlackout(false);
  };

  const timeValue = `${String(visual.hour).padStart(2, '0')}:${String(visual.minute).padStart(2, '0')}`;

  return (
    <div className="space-y-4">
      {/* Mode Switcher: Visual Guided vs Manual Cron */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="inline-flex items-center p-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-default)]">
          <button
            type="button"
            onClick={() => setMode('visual')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors ${
              mode === 'visual'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {lang === 'it' ? 'Costruttore guidato' : 'Guided builder'}
          </button>
          <button
            type="button"
            onClick={() => setMode('manual')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors ${
              mode === 'manual'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            {lang === 'it' ? 'Cron manuale' : 'Manual cron'}
          </button>
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs font-mono text-[var(--text-secondary)] bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded px-2.5 py-1">
          <Clock className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          <span>{cronExpression}</span>
        </div>
      </div>

      {/* VISUAL GUIDED BUILDER */}
      {mode === 'visual' ? (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]/60 p-3.5 space-y-3">
          {visual.custom && (
            <div className="text-[11px] text-amber-700 dark:text-amber-400 flex items-center justify-between gap-2 bg-amber-500/10 border border-amber-500/20 rounded px-2.5 py-1.5">
              <span>
                {lang === 'it'
                  ? 'Espressione cron personalizzata rilevata: scegli una frequenza sotto per sostituirla oppure passa a Cron manuale.'
                  : 'Custom cron expression detected: pick a guided rule below to replace it, or switch to Manual cron.'}
              </span>
            </div>
          )}

          {/* Frequency tabs */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'minutes', it: 'Ogni N minuti', en: 'Every N min' },
                { id: 'hours', it: 'Ogni N ore', en: 'Every N hours' },
                { id: 'daily', it: 'Ogni giorno', en: 'Daily' },
                { id: 'weekly', it: 'Settimanale', en: 'Weekly' },
                { id: 'monthly', it: 'Mensile', en: 'Monthly' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateVisual({ freq: opt.id })}
                className={`px-2.5 py-1 text-xs rounded-md border cursor-pointer transition-colors ${
                  !visual.custom && visual.freq === opt.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)] font-medium'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {lang === 'it' ? opt.it : opt.en}
              </button>
            ))}
          </div>

          {/* Frequency-specific controls */}
          {visual.freq === 'minutes' && (
            <div className="flex items-center gap-2.5 flex-wrap text-xs">
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'Esegui ogni' : 'Run every'}</span>
              <input
                type="number"
                min={1}
                max={59}
                value={visual.everyMinutes}
                onChange={(e) => updateVisual({ freq: 'minutes', everyMinutes: Number(e.target.value) || 1 })}
                className="w-20 px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              />
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'minuti' : 'minutes'}</span>
              <div className="flex items-center gap-1 ml-1">
                {[1, 5, 10, 15, 30].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => updateVisual({ freq: 'minutes', everyMinutes: n })}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded border cursor-pointer ${
                      visual.everyMinutes === n && !visual.custom
                        ? 'border-[var(--accent-primary)] text-[var(--accent-primary)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-default)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {n}m
                  </button>
                ))}
              </div>
            </div>
          )}

          {visual.freq === 'hours' && (
            <div className="flex items-center gap-2.5 flex-wrap text-xs">
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'Esegui ogni' : 'Run every'}</span>
              <input
                type="number"
                min={1}
                max={23}
                value={visual.everyHours}
                onChange={(e) => updateVisual({ freq: 'hours', everyHours: Number(e.target.value) || 1 })}
                className="w-20 px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              />
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'ore al minuto' : 'hours at minute'}</span>
              <input
                type="number"
                min={0}
                max={59}
                value={visual.minute}
                onChange={(e) => updateVisual({ freq: 'hours', minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) })}
                className="w-20 px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              />
            </div>
          )}

          {visual.freq === 'daily' && (
            <div className="flex items-center gap-2.5 flex-wrap text-xs">
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'Ogni giorno alle' : 'Every day at'}</span>
              <input
                type="time"
                value={timeValue}
                onChange={(e) => {
                  const [hh, mm] = e.target.value.split(':').map((x) => Number.parseInt(x, 10));
                  if (Number.isInteger(hh) && Number.isInteger(mm)) {
                    updateVisual({ freq: 'daily', hour: hh, minute: mm });
                  }
                }}
                className="px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              />
            </div>
          )}

          {visual.freq === 'weekly' && (
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center gap-1.5 flex-wrap">
                {WEEKDAYS_ORDERED.map((w) => {
                  const active = visual.weekdays.includes(w.dow);
                  return (
                    <button
                      key={w.dow}
                      type="button"
                      onClick={() => toggleVisualWeekday(w.dow)}
                      className={`px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {lang === 'it' ? w.it : w.en}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => updateVisual({ freq: 'weekly', weekdays: [1, 2, 3, 4, 5] })}
                  className="ml-1 text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  {lang === 'it' ? 'Lun–Ven' : 'Mon–Fri'}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'Orario' : 'At time'}</span>
                <input
                  type="time"
                  value={timeValue}
                  onChange={(e) => {
                    const [hh, mm] = e.target.value.split(':').map((x) => Number.parseInt(x, 10));
                    if (Number.isInteger(hh) && Number.isInteger(mm)) {
                      updateVisual({ freq: 'weekly', hour: hh, minute: mm });
                    }
                  }}
                  className="px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                />
              </div>
            </div>
          )}

          {visual.freq === 'monthly' && (
            <div className="flex items-center gap-2.5 flex-wrap text-xs">
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'Giorno del mese' : 'Day of month'}</span>
              <input
                type="number"
                min={1}
                max={31}
                value={visual.dayOfMonth}
                onChange={(e) => updateVisual({ freq: 'monthly', dayOfMonth: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })}
                className="w-20 px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              />
              <span className="text-[var(--text-secondary)]">{lang === 'it' ? 'alle' : 'at'}</span>
              <input
                type="time"
                value={timeValue}
                onChange={(e) => {
                  const [hh, mm] = e.target.value.split(':').map((x) => Number.parseInt(x, 10));
                  if (Number.isInteger(hh) && Number.isInteger(mm)) {
                    updateVisual({ freq: 'monthly', hour: hh, minute: mm });
                  }
                }}
                className="px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              />
            </div>
          )}
        </div>
      ) : (
        /* MANUAL CRON INPUT */
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            {CRON_PRESETS.map((p) => (
              <button
                key={p.expr}
                type="button"
                onClick={() => onCronChange(p.expr)}
                className={`px-2 py-1 text-xs rounded border cursor-pointer ${
                  cronExpression.trim() === p.expr
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {lang === 'it' ? p.it : p.en}
              </button>
            ))}
          </div>
          <div>
            <input
              type="text"
              value={cronExpression}
              onChange={(e) => onCronChange(e.target.value)}
              placeholder="*/15 * * * *"
              className="w-full px-3 py-2 text-sm font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
            />
            <div className="mt-1 text-[11px] font-mono text-[var(--text-muted)]">
              {lang === 'it'
                ? 'Formato 5 campi: minuto (0-59) · ora (0-23) · giorno (1-31) · mese (1-12) · giorno settimana (0-6, 0=Dom)'
                : '5-field format: minute (0-59) · hour (0-23) · day (1-31) · month (1-12) · weekday (0-6, 0=Sun)'}
            </div>
          </div>
        </div>
      )}

      {/* Timezone, Holiday Calendar & Misfire Policy */}
      <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-3`}>
        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            {lang === 'it' ? 'Fuso orario' : 'Timezone'}
          </label>
          <select
            value={timezone}
            onChange={(e) => onTimezoneChange(e.target.value)}
            className="w-full px-2.5 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            {SCHEDULE_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            {lang === 'it' ? 'Calendario festivi' : 'Holiday calendar'}
          </label>
          <select
            value={holidayCalendar}
            onChange={(e) => onHolidayCalendarChange(e.target.value as HolidayCalendarId)}
            className="w-full px-2.5 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            <option value="none">{lang === 'it' ? 'Nessuno (esegui anche nei festivi)' : 'None (run on holidays)'}</option>
            <option value="IT">{lang === 'it' ? 'Italia (IT · 12 festività nazionali)' : 'Italy (IT · 12 national holidays)'}</option>
            <option value="EU">{lang === 'it' ? 'Europa (EU · festivi TARGET2)' : 'Europe (EU · TARGET2 holidays)'}</option>
            <option value="US">{lang === 'it' ? 'Stati Uniti (US · festivi federali)' : 'United States (US · federal)'}</option>
          </select>
        </div>

        <div className={compact ? 'sm:col-span-2' : ''}>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            {lang === 'it' ? 'Politica run saltati (misfire)' : 'Missed run policy (misfire)'}
          </label>
          <div className="flex items-center gap-2 min-w-0">
            <select
              value={misfirePolicy}
              onChange={(e) => onMisfirePolicyChange(e.target.value as MisfirePolicy)}
              className="flex-1 min-w-0 px-2.5 py-2 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            >
              <option value="SKIP">{lang === 'it' ? 'Salta i run persi (SKIP)' : 'Skip missed runs (SKIP)'}</option>
              <option value="RUN_ONCE">{lang === 'it' ? 'Esegui 1 volta al rientro (RUN_ONCE)' : 'Run once on recovery (RUN_ONCE)'}</option>
              <option value="CATCH_UP">{lang === 'it' ? 'Recupera tutti, max 5 (CATCH_UP)' : 'Catch up missed, max 5 (CATCH_UP)'}</option>
            </select>
            <input
              type="number"
              min={15}
              max={86400}
              value={misfireGraceSec}
              onChange={(e) => onMisfireGraceSecChange(Math.min(86400, Math.max(15, Number(e.target.value) || 60)))}
              title={lang === 'it' ? 'Soglia di tolleranza in secondi prima di considerare il run saltato' : 'Grace threshold in seconds before a run is treated as misfired'}
              className="w-16 shrink-0 px-2 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            />
            <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">sec</span>
          </div>
        </div>
      </div>

      {/* Custom Blackout Windows */}
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]/50 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
            <CalendarOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{lang === 'it' ? 'Finestre di esclusione' : 'Blackout windows'}</span>
            {blackoutWindows.length > 0 && (
              <span className="font-mono text-[11px] text-[var(--text-muted)]">({blackoutWindows.length})</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() =>
                addBlackoutPreset({
                  label: lang === 'it' ? 'Weekend' : 'Weekends',
                  type: 'weekdays',
                  weekdays: [0, 6],
                })
              }
              className="px-2 py-0.5 text-[11px] rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              + {lang === 'it' ? 'Weekend' : 'Weekends'}
            </button>
            <button
              type="button"
              onClick={() =>
                addBlackoutPreset({
                  label: lang === 'it' ? 'Manutenzione notturna' : 'Night maintenance',
                  type: 'daily_window',
                  startTime: '01:00',
                  endTime: '04:00',
                })
              }
              className="px-2 py-0.5 text-[11px] rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              + 01:00–04:00
            </button>
            <button
              type="button"
              onClick={() => setAddingBlackout((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border border-[var(--accent-primary)]/40 text-[var(--accent-primary)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              {lang === 'it' ? 'Nuova regola' : 'Add rule'}
            </button>
          </div>
        </div>

        {addingBlackout && (
          <div className="p-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] space-y-2.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={bwType}
                onChange={(e) => setBwType(e.target.value as BlackoutWindow['type'])}
                className="px-2.5 py-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              >
                <option value="date">{lang === 'it' ? 'Data singola' : 'Single date'}</option>
                <option value="date_range">{lang === 'it' ? 'Periodo (da / a)' : 'Date range'}</option>
                <option value="daily_window">{lang === 'it' ? 'Fascia oraria giornaliera' : 'Daily time window'}</option>
                <option value="weekdays">{lang === 'it' ? 'Giorni della settimana' : 'Weekdays'}</option>
              </select>
              <input
                type="text"
                value={bwLabel}
                onChange={(e) => setBwLabel(e.target.value)}
                placeholder={lang === 'it' ? 'Etichetta (es. Chiusura estiva)' : 'Label (e.g. Summer freeze)'}
                className="px-2.5 py-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              />
            </div>

            {bwType === 'date' && (
              <input
                type="date"
                value={bwDate}
                onChange={(e) => setBwDate(e.target.value)}
                className="px-2.5 py-1.5 font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
              />
            )}

            {bwType === 'date_range' && (
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="date"
                  value={bwStartDate}
                  onChange={(e) => setBwStartDate(e.target.value)}
                  className="px-2.5 py-1.5 font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
                <span className="text-[var(--text-muted)]">→</span>
                <input
                  type="date"
                  value={bwEndDate}
                  onChange={(e) => setBwEndDate(e.target.value)}
                  className="px-2.5 py-1.5 font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            )}

            {bwType === 'daily_window' && (
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="time"
                  value={bwStartTime}
                  onChange={(e) => setBwStartTime(e.target.value)}
                  className="px-2.5 py-1.5 font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
                <span className="text-[var(--text-muted)]">–</span>
                <input
                  type="time"
                  value={bwEndTime}
                  onChange={(e) => setBwEndTime(e.target.value)}
                  className="px-2.5 py-1.5 font-mono rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            )}

            {bwType === 'weekdays' && (
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS_ORDERED.map((w) => {
                  const active = bwWeekdays.includes(w.dow);
                  return (
                    <button
                      key={w.dow}
                      type="button"
                      onClick={() =>
                        setBwWeekdays((prev) =>
                          prev.includes(w.dow) ? prev.filter((x) => x !== w.dow) : [...prev, w.dow]
                        )
                      }
                      className={`px-2 py-0.5 rounded border text-xs cursor-pointer ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                          : 'border-[var(--border-default)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {lang === 'it' ? w.it : w.en}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddingBlackout(false)}
                className="px-2.5 py-1 rounded border border-[var(--border-default)] text-[var(--text-secondary)] cursor-pointer"
              >
                {lang === 'it' ? 'Annulla' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={handleAddCustomBlackout}
                className="px-3 py-1 font-medium rounded bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                {lang === 'it' ? 'Aggiungi' : 'Add'}
              </button>
            </div>
          </div>
        )}

        {blackoutWindows.length === 0 ? (
          <div className="text-[11px] text-[var(--text-muted)]">
            {lang === 'it'
              ? 'Nessuna esclusione personalizzata. Usa i pulsanti sopra per escludere weekend, fasce orarie o periodi.'
              : 'No custom exclusions. Use the buttons above to exclude weekends, hours, or date ranges.'}
          </div>
        ) : (
          <ul className="space-y-1.5">
            {blackoutWindows.map((w) => (
              <li
                key={w.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-default)] text-xs"
              >
                <span className="text-[var(--text-primary)] truncate">{formatBlackoutSummary(w, lang)}</span>
                <button
                  type="button"
                  onClick={() => onBlackoutWindowsChange(blackoutWindows.filter((x) => x.id !== w.id))}
                  aria-label="Remove exclusion"
                  className="p-1 text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Live Preview */}
      {showPreview && preview && (
        <div className="pt-3 border-t border-[var(--border-divider)] space-y-2.5">
          {preview.valid ? (
            <>
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{lang === 'it' ? preview.descriptionIt : preview.descriptionEn}</span>
              </div>
              <div className="text-xs text-[var(--text-secondary)]">
                {lang === 'it' ? 'Prossime 5 esecuzioni valide:' : 'Next 5 valid runs:'}
              </div>
              <ol className="space-y-1.5 font-mono text-xs tabular-nums">
                {preview.nextRuns.map((iso, idx) => (
                  <li
                    key={iso}
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  >
                    <CalendarClock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <span className="text-[var(--text-muted)]">#{idx + 1}</span>
                    <span>{formatDateTime(iso, lang)}</span>
                  </li>
                ))}
              </ol>
              {preview.skippedSamples && preview.skippedSamples.length > 0 && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1">
                  <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                    {lang === 'it' ? 'Esecuzioni saltate da festivi o esclusioni:' : 'Runs skipped by holidays or blackouts:'}
                  </div>
                  {preview.skippedSamples.map((s) => (
                    <div key={s.timestamp} className="text-[11px] font-mono text-amber-900/90 dark:text-amber-200/90">
                      {formatDateTime(s.timestamp, lang)} — {lang === 'it' ? s.reasonIt : s.reasonEn}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{preview.error}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
