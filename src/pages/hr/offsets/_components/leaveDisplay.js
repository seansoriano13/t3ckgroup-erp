import { useMemo } from 'react';
import { CalendarDays, History, Inbox, Printer, Scale } from 'lucide-react';
import { formatWindow } from '../../../../utils/time';
import { STATUS_THEME } from '../../../../constants/statusTheme';
import { ENTRY_KINDS } from '../../../../components/calendar/entryKinds';
import { recordKey } from './useDocumentCenter';
import { CAPTION_BASE } from "@/lib/captionStyle";
import { manilaDate, manilaToday } from "@/lib/manilaDate";

/** Formatting and small derived views shared by the Leaves Manager's views. */

export { recordKey };

/**
 * When HR decided a record. SIL and LWOP rows have no updated_at, only the
 * time HR processed them, so both are read.
 */
export const decidedAt = (r) => r?.updated_at || r?.hr_processed_at || null;

/** The Manila day a record was decided, as `YYYY-MM-DD`, or '' when unknown. */
export const decidedDay = (r) => {
  const at = decidedAt(r);
  return at ? manilaDate(at) : '';
};

/** The Leaves Manager's views, in sidebar order. */
export const LEAVE_VIEWS = [
  { value: 'pending', label: 'Pending', icon: Inbox },
  { value: 'calendar', label: 'Calendar', icon: CalendarDays },
  { value: 'history', label: 'Request History', icon: History },
  { value: 'documents', label: 'Document Center', icon: Printer },
  { value: 'balances', label: 'Employee Balances', icon: Scale },
];

export const LEAVE_TYPES = ['OFFSET', 'SIL', 'LWOP', 'OVERTIME', 'UNDERTIME'];

const typeMeta = (kind) => {
  const { label, chip, dot, bar } = ENTRY_KINDS[kind];
  return { label, chip, dot, solid: dot, bar };
};

/** Colours and names come from the Calendar's entry kinds, so a type looks the same on every screen. */
export const TYPE_META = Object.fromEntries(LEAVE_TYPES.map((t) => [t, typeMeta(t)]));

// A status badge's theme, and the matching dot on the request's activity timeline.
const THEME_DOT = {
  [STATUS_THEME.GREEN]: 'bg-green-9',
  [STATUS_THEME.BLUE]: 'bg-blue-9',
  [STATUS_THEME.RED]: 'bg-red-9',
  [STATUS_THEME.AMBER]: 'bg-amber-9',
  [STATUS_THEME.MAUVE]: 'bg-mauve-9',
};
const status = (label, theme) => ({ label, theme, dot: THEME_DOT[theme] });

const STATUS_META = {
  APPROVED: status('Approved', STATUS_THEME.GREEN),
  APPROVED_OFFSET: status('Approved · Offset', STATUS_THEME.GREEN),
  APPROVED_PAID: status('Approved · Paid OT', STATUS_THEME.BLUE),
  REJECTED: status('Declined', STATUS_THEME.RED),
};

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const isOverdue = (r) => (r.date || '').slice(0, 10) < todayIso();

/** Label, StatusBadge theme and timeline dot color for a record's current state, pending included. */
export function statusOf(r) {
  if (r.status === 'PENDING') return isOverdue(r) ? status('Overdue', STATUS_THEME.RED) : status('Pending', STATUS_THEME.AMBER);
  return STATUS_META[r.status] || status(r.status, STATUS_THEME.MAUVE);
}

/** A balance column as a number; blank or missing counts as zero. */
export const num = (v) => Number(v) || 0;

export const fmtDay = (v, o = { month: 'short', day: 'numeric' }) => new Date(v).toLocaleDateString('en-US', o);

/** "Oct 6" or "Oct 6 – Oct 8"; `long` adds the weekday. */
export function fmtRange(r, long = false) {
  const o = long ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' };
  return r.dayCount > 1 ? `${fmtDay(r.startDate, o)} – ${fmtDay(r.endDate, o)}` : fmtDay(r.date, o);
}

export const windowOf = (r) => (r.start_time && r.end_time ? formatWindow(r.start_time, r.end_time) : null);

/** Hours for display: at most 2 decimals, so 3.5999999999999996 shows as 3.6. */
export const fmtHours = (v) => Math.round(num(v) * 100) / 100;

/** Hours HR granted, and whether that differs from what was asked (#328). Rounded for display. */
export function hoursOf(r) {
  const requested = fmtHours(r.hours);
  const approved = r.approved_hours == null ? null : fmtHours(r.approved_hours);
  // HR may approve fewer hours on Overtime, Offset and Undertime (#1526: undertime showed the hours asked for).
  const changed = ['OVERTIME', 'OFFSET', 'UNDERTIME'].includes(r.type) && approved != null && approved !== requested;
  return { requested, granted: changed ? approved : requested, changed };
}

export const balanceFor = (r) =>
  r.type === 'OFFSET' ? r.employee?.offset_hours_balance : r.type === 'SIL' ? r.employee?.sil_hours_balance : null;

/** "3 d", "5 h"; a plain date once older than a month. */
export function relTime(iso) {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} m`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d`;
  return fmtDay(iso);
}

export function ago(iso) {
  const t = relTime(iso);
  return /\d [mhd]$/.test(t) ? `${t} ago` : t;
}

/** Pending hours per `${employeeId}_${type}`, from the whole (unfiltered) queue. */
export function usePendingByEmployee(pendingLeaves) {
  return useMemo(() => {
    const m = new Map();
    for (const r of pendingLeaves) {
      const k = `${r.employee_id}_${r.type}`;
      m.set(k, (m.get(k) || 0) + parseFloat(r.hours || 0));
    }
    return m;
  }, [pendingLeaves]);
}

/**
 * Today and tomorrow as Manila dates, and the day after as the end of the
 * window (exclusive), for "Who is out". Manila keeps no daylight saving, so a
 * day is always 24 hours.
 */
export function outWindow(now = new Date()) {
  const DAY = 86_400_000;
  return {
    today: manilaToday(now),
    tomorrow: manilaToday(new Date(now.getTime() + DAY)),
    end: manilaToday(new Date(now.getTime() + 2 * DAY)),
  };
}

const OUT_STATUSES = ['APPROVED', 'APPROVED_OFFSET', 'APPROVED_PAID'];
const OUT_TYPES = ['OFFSET', 'SIL', 'LWOP'];

/** The approved leave rows that count as someone being out. */
export const isOutRow = (r) => OUT_STATUSES.includes(r.status) && OUT_TYPES.includes(r.type);

/** Who is out today / tomorrow, from the per-day approved rows. */
export function useWhoIsOut(approvedLeaves, now) {
  return useMemo(() => {
    const { today, tomorrow } = outWindow(now);
    const pick = (day) => {
      const m = new Map();
      approvedLeaves.filter((r) => isOutRow(r) && (r.date || '').slice(0, 10) === day).forEach((r) => m.set(`${r.employee_id}_${r.type}`, r));
      return [...m.values()];
    };
    return { today: pick(today), tomorrow: pick(tomorrow) };
  }, [approvedLeaves, now]);
}

export const LABEL = `${CAPTION_BASE} tracking-wider text-muted-foreground`;
