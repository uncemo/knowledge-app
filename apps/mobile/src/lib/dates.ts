/**
 * Every date the owner sees goes through here (DESIGN.md 3, "Dates").
 * `date` fields are calendar days ("YYYY-MM-DD") and are parsed as LOCAL dates, never through
 * `new Date(str)` (which reads them as UTC midnight and can shift the day).
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-11-15" -> local Date at midnight, or null if it is not a calendar day. */
export function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const m = ISO_DAY.exec(value.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isIsoDay(value: string): boolean {
  return parseDate(value) !== null;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function dayDiff(d: Date, now = new Date()): number {
  return Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86_400_000);
}

function absolute(d: Date, now = new Date()): string {
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/**
 * A calendar day: "Today", "Yesterday", "Tomorrow", else "12 Nov" (this year) / "12 Nov 2025".
 * `relative: false` always gives the absolute form (used inside names).
 * Unparseable input is returned unchanged.
 */
export function formatDate(value: string | null | undefined, opts: { relative?: boolean } = {}): string {
  if (!value) return '';
  const d = parseDate(value);
  if (!d) return value;
  if (opts.relative !== false) {
    const diff = dayDiff(d);
    if (diff === 0) return 'Today';
    if (diff === -1) return 'Yesterday';
    if (diff === 1) return 'Tomorrow';
  }
  return absolute(d);
}

/** "14:05" or "2:05 PM", following the device's 12/24 hour setting. */
export function clockTime(d: Date): string {
  try {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

/**
 * A `created_at` timestamp: today -> "14:05"; yesterday -> "Yesterday"; within 6 days ->
 * "Tuesday"; else "12 Nov" / "12 Nov 2025".
 */
export function formatTime(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const diff = dayDiff(d);
  if (diff === 0) return clockTime(d);
  if (diff === -1) return 'Yesterday';
  if (diff < 0 && diff >= -6) return WEEKDAYS[d.getDay()];
  return absolute(d);
}

/** Date and time together, for a note's meta line: "12 Nov, 14:05" / "Today, 14:05". */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const diff = dayDiff(d);
  const day = diff === 0 ? 'Today' : diff === -1 ? 'Yesterday' : absolute(d);
  return `${day}, ${clockTime(d)}`;
}

/** "since 3 Mar", "until 12 Nov", "3 Mar to 12 Nov", or "" when neither is set. */
export function formatRange(start: string | null | undefined, end: string | null | undefined): string {
  const s = start ? formatDate(start, { relative: false }) : '';
  const e = end ? formatDate(end, { relative: false }) : '';
  if (s && e) return `${s} to ${e}`;
  if (s) return `since ${s}`;
  if (e) return `until ${e}`;
  return '';
}

/** Rewrites ISO days inside a name: "Talk with Zed on 2026-11-15 (2)" -> "Talk with Zed on 15 Nov (2)". */
export function rewriteDatesIn(text: string): string {
  return text.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (iso) => formatDate(iso, { relative: false }));
}
