/**
 * Pure zero-dependency 5-field Cron expression parser, holiday calendar evaluator,
 * blackout window filter, and deterministic next-run calculator.
 * Format: <minute 0-59> <hour 0-23> <day-of-month 1-31> <month 1-12> <day-of-week 0-6 (0=Sun)>
 * Supports *, step (*\/n, a-b/n), ranges (a-b), lists (a,b,c), and day-of-week 7 as Sunday.
 */

import type { BlackoutWindow, HolidayCalendarId } from './types.js';

export interface ParsedCronField {
  values: Set<number>;
  wildcard: boolean;
}

export interface ParsedCronExpression {
  raw: string;
  minute: ParsedCronField;
  hour: ParsedCronField;
  dayOfMonth: ParsedCronField;
  month: ParsedCronField;
  dayOfWeek: ParsedCronField;
}

export interface CronValidationResult {
  valid: boolean;
  error?: string;
  parsed?: ParsedCronExpression;
}

export interface ScheduleFilterOptions {
  holidayCalendar?: HolidayCalendarId;
  blackoutWindows?: BlackoutWindow[];
}

export interface SkippedOccurrence {
  timestamp: string;
  reasonIt: string;
  reasonEn: string;
}

export interface CronSchedulePreview {
  nextRuns: string[];
  skippedSamples: SkippedOccurrence[];
  descriptionIt: string;
  descriptionEn: string;
}

function parseField(token: string, min: number, max: number, allowSevenAsZero = false): ParsedCronField {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('Empty cron field');
  }
  const values = new Set<number>();
  const wildcard = trimmed === '*';

  const parts = trimmed.split(',');
  for (const part of parts) {
    if (!part) throw new Error(`Invalid empty list segment in "${token}"`);
    const stepSplit = part.split('/');
    if (stepSplit.length > 2) throw new Error(`Invalid step syntax "${part}"`);

    const rangeExpr = stepSplit[0];
    const step = stepSplit.length === 2 ? Number.parseInt(stepSplit[1], 10) : 1;
    if (!Number.isInteger(step) || step <= 0 || String(step) !== (stepSplit[1] ?? '1')) {
      throw new Error(`Invalid step value in "${part}"`);
    }

    let start: number;
    let end: number;

    if (rangeExpr === '*') {
      start = min;
      end = max;
    } else if (rangeExpr.includes('-')) {
      const [sStr, eStr] = rangeExpr.split('-');
      if (rangeExpr.split('-').length !== 2) throw new Error(`Invalid range "${rangeExpr}"`);
      start = Number.parseInt(sStr, 10);
      end = Number.parseInt(eStr, 10);
      if (!Number.isInteger(start) || !Number.isInteger(end) || String(start) !== sStr || String(end) !== eStr) {
        throw new Error(`Non-numeric range "${rangeExpr}"`);
      }
      if (allowSevenAsZero && end === 7) end = 6;
      if (start > end) throw new Error(`Range start > end in "${rangeExpr}"`);
    } else {
      const val = Number.parseInt(rangeExpr, 10);
      if (!Number.isInteger(val) || String(val) !== rangeExpr) {
        throw new Error(`Invalid value "${rangeExpr}"`);
      }
      start = val;
      end = stepSplit.length === 2 ? max : val;
    }

    const effectiveMax = allowSevenAsZero ? 7 : max;
    if (start < min || end > effectiveMax) {
      throw new Error(`Value out of bounds [${min}-${max}] in "${part}"`);
    }

    for (let v = start; v <= end; v += step) {
      values.add(allowSevenAsZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    throw new Error(`Field "${token}" matched no values`);
  }

  return { values, wildcard };
}

export function validateCronExpression(expression: string): CronValidationResult {
  const normalized = expression.trim().replace(/\s+/g, ' ');
  const parts = normalized.split(' ');
  if (parts.length !== 5) {
    return {
      valid: false,
      error: `Expected 5 cron fields (minute hour dom month dow), got ${parts.length}`,
    };
  }

  try {
    const parsed: ParsedCronExpression = {
      raw: normalized,
      minute: parseField(parts[0], 0, 59),
      hour: parseField(parts[1], 0, 23),
      dayOfMonth: parseField(parts[2], 1, 31),
      month: parseField(parts[3], 1, 12),
      dayOfWeek: parseField(parts[4], 0, 6, true),
    };
    return { valid: true, parsed };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid cron expression',
    };
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dayOfWeek: number;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = getFormatter(timeZone).formatToParts(date);
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;

  for (const p of parts) {
    if (p.type === 'year') year = Number.parseInt(p.value, 10);
    else if (p.type === 'month') month = Number.parseInt(p.value, 10);
    else if (p.type === 'day') day = Number.parseInt(p.value, 10);
    else if (p.type === 'hour') hour = Number.parseInt(p.value, 10) % 24;
    else if (p.type === 'minute') minute = Number.parseInt(p.value, 10);
    else if (p.type === 'weekday') dayOfWeek = WEEKDAY_MAP[p.value] ?? 0;
  }

  return { year, month, day, hour, minute, dayOfWeek };
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ==================== HOLIDAY CALENDARS & BLACKOUT WINDOWS ====================

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function addDaysUtc(year: number, month: number, day: number, deltaDays: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Meeus/Jones/Butcher Gregorian Easter algorithm.
 */
function getEasterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return formatYmd(year, month, day);
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): string {
  const lastDate = new Date(Date.UTC(year, month, 0));
  const lastDow = lastDate.getUTCDay();
  const back = (lastDow - weekday + 7) % 7;
  return formatYmd(year, month, lastDate.getUTCDate() - back);
}

interface HolidayEntry {
  it: string;
  en: string;
}

const holidayCache = new Map<string, Map<string, HolidayEntry>>();

export function getHolidaysForYear(calendar: HolidayCalendarId, year: number): Map<string, HolidayEntry> {
  if (calendar === 'none') return new Map();
  const cacheKey = `${calendar}:${year}`;
  const cached = holidayCache.get(cacheKey);
  if (cached) return cached;

  const map = new Map<string, HolidayEntry>();
  const easter = getEasterSunday(year);

  if (calendar === 'IT') {
    map.set(formatYmd(year, 1, 1), { it: 'Capodanno', en: "New Year's Day" });
    map.set(formatYmd(year, 1, 6), { it: 'Epifania', en: 'Epiphany' });
    map.set(formatYmd(year, easter.month, easter.day), { it: 'Pasqua', en: 'Easter Sunday' });
    map.set(addDaysUtc(year, easter.month, easter.day, 1), { it: 'Pasquetta', en: 'Easter Monday' });
    map.set(formatYmd(year, 4, 25), { it: 'Festa della Liberazione', en: 'Liberation Day' });
    map.set(formatYmd(year, 5, 1), { it: 'Festa dei Lavoratori', en: 'Labour Day' });
    map.set(formatYmd(year, 6, 2), { it: 'Festa della Repubblica', en: 'Republic Day' });
    map.set(formatYmd(year, 8, 15), { it: 'Ferragosto', en: 'Assumption Day' });
    map.set(formatYmd(year, 11, 1), { it: 'Ognissanti', en: "All Saints' Day" });
    map.set(formatYmd(year, 12, 8), { it: 'Immacolata Concezione', en: 'Immaculate Conception' });
    map.set(formatYmd(year, 12, 25), { it: 'Natale', en: 'Christmas Day' });
    map.set(formatYmd(year, 12, 26), { it: 'Santo Stefano', en: "St. Stephen's Day" });
  } else if (calendar === 'EU') {
    map.set(formatYmd(year, 1, 1), { it: 'Capodanno (EU)', en: "New Year's Day (EU)" });
    map.set(addDaysUtc(year, easter.month, easter.day, -2), { it: 'Venerdì Santo (EU)', en: 'Good Friday (EU)' });
    map.set(addDaysUtc(year, easter.month, easter.day, 1), { it: 'Lunedì di Pasqua (EU)', en: 'Easter Monday (EU)' });
    map.set(formatYmd(year, 5, 1), { it: 'Festa dei Lavoratori (EU)', en: 'Labour Day (EU)' });
    map.set(formatYmd(year, 12, 25), { it: 'Natale (EU)', en: 'Christmas Day (EU)' });
    map.set(formatYmd(year, 12, 26), { it: 'Santo Stefano (EU)', en: 'Boxing Day (EU)' });
  } else if (calendar === 'US') {
    map.set(formatYmd(year, 1, 1), { it: 'Capodanno (US)', en: "New Year's Day (US)" });
    map.set(nthWeekdayOfMonth(year, 1, 1, 3), { it: 'MLK Day (US)', en: 'Martin Luther King Jr. Day' });
    map.set(lastWeekdayOfMonth(year, 5, 1), { it: 'Memorial Day (US)', en: 'Memorial Day' });
    map.set(formatYmd(year, 6, 19), { it: 'Juneteenth (US)', en: 'Juneteenth' });
    map.set(formatYmd(year, 7, 4), { it: 'Independence Day (US)', en: 'Independence Day' });
    map.set(nthWeekdayOfMonth(year, 9, 1, 1), { it: 'Labor Day (US)', en: 'Labor Day' });
    map.set(formatYmd(year, 11, 11), { it: 'Veterans Day (US)', en: 'Veterans Day' });
    map.set(nthWeekdayOfMonth(year, 11, 4, 4), { it: 'Thanksgiving (US)', en: 'Thanksgiving Day' });
    map.set(formatYmd(year, 12, 25), { it: 'Natale (US)', en: 'Christmas Day (US)' });
  }

  holidayCache.set(cacheKey, map);
  return map;
}

function parseMinutesOfDay(hhmm?: string): number | null {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map((n) => Number.parseInt(n, 10));
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function checkScheduleExclusion(
  z: ZonedParts,
  filter?: ScheduleFilterOptions
): { excluded: false } | { excluded: true; wholeDay: boolean; reasonIt: string; reasonEn: string } {
  if (!filter) return { excluded: false };

  const ymd = formatYmd(z.year, z.month, z.day);

  // 1. Holiday calendar check (whole day)
  if (filter.holidayCalendar && filter.holidayCalendar !== 'none') {
    const holiday = getHolidaysForYear(filter.holidayCalendar, z.year).get(ymd);
    if (holiday) {
      return {
        excluded: true,
        wholeDay: true,
        reasonIt: `Festivo (${filter.holidayCalendar}): ${holiday.it}`,
        reasonEn: `Holiday (${filter.holidayCalendar}): ${holiday.en}`,
      };
    }
  }

  // 2. Custom blackout windows
  const windows = filter.blackoutWindows ?? [];
  const currentMinute = z.hour * 60 + z.minute;

  for (const w of windows) {
    const label = w.label || w.type;
    if (w.type === 'date' && w.date === ymd) {
      return {
        excluded: true,
        wholeDay: true,
        reasonIt: `Esclusione data: ${label}`,
        reasonEn: `Blackout date: ${label}`,
      };
    }
    if (w.type === 'date_range' && w.startDate && w.endDate && ymd >= w.startDate && ymd <= w.endDate) {
      return {
        excluded: true,
        wholeDay: true,
        reasonIt: `Finestra esclusione: ${label}`,
        reasonEn: `Blackout period: ${label}`,
      };
    }
    if (w.type === 'weekdays' && Array.isArray(w.weekdays) && w.weekdays.includes(z.dayOfWeek)) {
      return {
        excluded: true,
        wholeDay: true,
        reasonIt: `Giorno escluso: ${label}`,
        reasonEn: `Excluded weekday: ${label}`,
      };
    }
    if (w.type === 'daily_window') {
      const startMin = parseMinutesOfDay(w.startTime);
      const endMin = parseMinutesOfDay(w.endTime);
      if (startMin !== null && endMin !== null && startMin !== endMin) {
        const inside =
          startMin < endMin
            ? currentMinute >= startMin && currentMinute < endMin
            : currentMinute >= startMin || currentMinute < endMin;
        if (inside) {
          return {
            excluded: true,
            wholeDay: false,
            reasonIt: `Fascia oraria esclusa (${w.startTime}–${w.endTime}): ${label}`,
            reasonEn: `Blackout hours (${w.startTime}–${w.endTime}): ${label}`,
          };
        }
      }
    }
  }

  return { excluded: false };
}

function matchesCron(parsed: ParsedCronExpression, z: ZonedParts): boolean {
  if (!parsed.minute.values.has(z.minute)) return false;
  if (!parsed.hour.values.has(z.hour)) return false;
  if (!parsed.month.values.has(z.month)) return false;

  const domMatch = parsed.dayOfMonth.values.has(z.day);
  const dowMatch = parsed.dayOfWeek.values.has(z.dayOfWeek);

  // Standard Vixie cron semantics: if both DOM and DOW are restricted, either matching suffices.
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/**
 * Deterministic next N run timestamps (ISO UTC strings) evaluated in the given IANA timezone,
 * respecting optional holiday calendars and blackout windows.
 */
export function getNextCronRuns(
  expression: string,
  count = 5,
  timezone = 'UTC',
  fromDate = new Date(),
  filter?: ScheduleFilterOptions
): string[] {
  return previewCronSchedule(expression, count, timezone, fromDate, filter).nextRuns;
}

/**
 * Preview next N valid runs AND up to 5 skipped occurrences caused by holiday/blackout exclusions.
 */
export function previewCronSchedule(
  expression: string,
  count = 5,
  timezone = 'UTC',
  fromDate = new Date(),
  filter?: ScheduleFilterOptions
): CronSchedulePreview {
  const check = validateCronExpression(expression);
  if (!check.valid || !check.parsed) {
    throw new Error(check.error ?? 'Invalid cron expression');
  }
  const tz = isValidTimezone(timezone) ? timezone : 'UTC';
  const parsed = check.parsed;
  const results: string[] = [];
  const skippedSamples: SkippedOccurrence[] = [];
  const hasFilters = Boolean(
    (filter?.holidayCalendar && filter.holidayCalendar !== 'none') ||
      (filter?.blackoutWindows && filter.blackoutWindows.length > 0)
  );

  // Start at the next whole minute boundary
  let cursorMs = Math.floor(fromDate.getTime() / 60000) * 60000 + 60000;
  // Cap scan at 2 years with fast-skip by hour/day
  const maxCursorMs = cursorMs + 366 * 2 * 24 * 60 * 60 * 1000;

  while (results.length < count && cursorMs <= maxCursorMs) {
    const candidate = new Date(cursorMs);
    const z = getZonedParts(candidate, tz);

    if (!parsed.month.values.has(z.month)) {
      cursorMs += 24 * 60 * 60 * 1000 - (z.hour * 60 + z.minute) * 60000;
      continue;
    }

    const domMatch = parsed.dayOfMonth.values.has(z.day);
    const dowMatch = parsed.dayOfWeek.values.has(z.dayOfWeek);
    const dayOk =
      !parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard
        ? domMatch || dowMatch
        : domMatch && dowMatch;

    if (!dayOk) {
      cursorMs += (24 * 60 - (z.hour * 60 + z.minute)) * 60000;
      continue;
    }

    if (!parsed.hour.values.has(z.hour)) {
      cursorMs += (60 - z.minute) * 60000;
      continue;
    }

    if (matchesCron(parsed, z)) {
      if (hasFilters) {
        const excl = checkScheduleExclusion(z, filter);
        if (excl.excluded) {
          if (skippedSamples.length < 5) {
            skippedSamples.push({
              timestamp: candidate.toISOString(),
              reasonIt: excl.reasonIt,
              reasonEn: excl.reasonEn,
            });
          }
          if (excl.wholeDay) {
            cursorMs += (24 * 60 - (z.hour * 60 + z.minute)) * 60000;
          } else {
            cursorMs += 60000;
          }
          continue;
        }
      }
      results.push(candidate.toISOString());
    }
    cursorMs += 60000;
  }

  return {
    nextRuns: results,
    skippedSamples,
    descriptionIt: describeCronExpression(expression, 'it'),
    descriptionEn: describeCronExpression(expression, 'en'),
  };
}

/**
 * Count how many valid scheduled occurrences fell between `scheduledMs` (inclusive) and `nowMs` (inclusive),
 * capped at `maxCount` for safe CATCH_UP misfire execution.
 */
export function countMissedCronRuns(
  expression: string,
  scheduledAtIso: string,
  nowDate: Date,
  timezone = 'UTC',
  filter?: ScheduleFilterOptions,
  maxCount = 5
): string[] {
  const scheduledMs = Date.parse(scheduledAtIso);
  if (!Number.isFinite(scheduledMs)) return [];
  const nowMs = nowDate.getTime();
  if (scheduledMs > nowMs) return [];

  // Start 1 minute prior to scheduledMs so scheduledMs itself is included if it matches
  const candidates = getNextCronRuns(expression, maxCount, timezone, new Date(scheduledMs - 60000), filter);
  return candidates.filter((iso) => Date.parse(iso) <= nowMs);
}

const DOW_LABELS_IT = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
const DOW_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function describeCronExpression(expression: string, lang: 'it' | 'en' = 'it'): string {
  const check = validateCronExpression(expression);
  if (!check.valid || !check.parsed) return lang === 'it' ? 'Espressione non valida' : 'Invalid expression';

  const [m, h, dom, mon, dow] = expression.trim().split(/\s+/);
  if (m === '*' && h === '*' && dom === '*' && mon === '*' && dow === '*') {
    return lang === 'it' ? 'Ogni minuto' : 'Every minute';
  }
  if (m.startsWith('*/') && h === '*' && dom === '*' && mon === '*' && dow === '*') {
    const step = m.slice(2);
    return lang === 'it' ? `Ogni ${step} minuti` : `Every ${step} minutes`;
  }
  if (/^\d+$/.test(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') {
    return lang === 'it' ? `Ogni ora al minuto :${m.padStart(2, '0')}` : `Hourly at :${m.padStart(2, '0')}`;
  }
  if (/^\d+$/.test(m) && h.startsWith('*/') && dom === '*' && mon === '*' && dow === '*') {
    const step = h.slice(2);
    return lang === 'it'
      ? `Ogni ${step} ore al minuto :${m.padStart(2, '0')}`
      : `Every ${step} hours at :${m.padStart(2, '0')}`;
  }
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && mon === '*' && dow === '*') {
    return lang === 'it'
      ? `Ogni giorno alle ${h.padStart(2, '0')}:${m.padStart(2, '0')}`
      : `Daily at ${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
  }
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && mon === '*' && dow !== '*') {
    const labels = lang === 'it' ? DOW_LABELS_IT : DOW_LABELS_EN;
    const days = Array.from(check.parsed.dayOfWeek.values)
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
      .map((d) => labels[d] ?? String(d))
      .join(', ');
    return lang === 'it'
      ? `${days} alle ${h.padStart(2, '0')}:${m.padStart(2, '0')}`
      : `${days} at ${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
  }
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && /^\d+$/.test(dom) && mon === '*' && dow === '*') {
    return lang === 'it'
      ? `Ogni mese il giorno ${dom} alle ${h.padStart(2, '0')}:${m.padStart(2, '0')}`
      : `Monthly on day ${dom} at ${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
  }
  return `Cron (${m} ${h} ${dom} ${mon} ${dow})`;
}
