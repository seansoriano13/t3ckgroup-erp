import { CalendarCheck, Flag, ListChecks, CalendarClock, CalendarDays, CalendarOff, ClipboardList, Hourglass, Landmark, PartyPopper, Timer, Users, Wrench } from 'lucide-react';
import MeetingDetail, { MeetingDetailActions } from './MeetingDetail.jsx';
import SorDateDetail from './SorDateDetail.jsx';
import DueDateDetail from './DueDateDetail.jsx';
import HolidayDetail from './HolidayDetail.jsx';
import { DUE_KIND, dueLineText, isFinishedDue, taskStatusLabel } from './dueDate.js';
import { formatEntryTime } from './entryFormat.js';
import { shortName } from './entrySpan.js';
import { ACTIVITY_COLORS } from '@/constants/activityColors';

/**
 * The Calendar's entry-kind registry (ADR 0037). One entry per `kind` the
 * server's `calendar_entries()` can return; it holds everything a screen needs
 * to draw that kind. Adding a kind is one branch in the SQL function plus one
 * entry here. No screen, filter or toggle changes.
 *
 *   layer    which toggle owns it (a key of LAYERS)
 *   label    the name people read
 *   icon     lucide icon
 *   chip     colour tokens for a month-cell chip / list row
 *   dot      colour token for a small marker (also the solid fill)
 *   bar      colour token for a soft bar (Gantt-style spans)
 *   Detail   optional component that replaces the default detail body; it
 *            receives `{ entry }`. Omit it to get the shared who/when/hours.
 *   Actions  optional component for the detail panel's pinned footer; it receives `{ entry }`.
 *
 * The rest say how an entry reads; each has a default in `shared`, so a kind gives only what differs:
 *
 *   lineText(entry)  its one line in the month and the phone's list
 *   hover(entry)     the month line's tooltip
 *   when(entry)      the second line of the phone's list, after the label
 *   people(entry)    who it belongs to, for the people filter; null when it belongs to no one, so the filter keeps it
 */
export const LAYERS = [
  { key: 'meetings', label: 'Meetings', icon: Users },
  { key: 'timeOff', label: 'Time Off', icon: CalendarDays },
  { key: 'overtime', label: 'Overtime', icon: Timer },
  { key: 'sorDates', label: 'SOR dates', icon: CalendarCheck },
  // `calendarPageOnly`: a filtered view (HR's Time Off & Overtime tab, My Requests) has no trace of this layer.
  { key: 'dueDates', label: 'Due Dates', icon: Flag, calendarPageOnly: true },
  // Company holidays from Settings > HR & Schedule. Shown in the Time Off views too: they explain a gap.
  { key: 'holidays', label: 'Holidays', icon: Landmark },
];

/** The layers a view offers: a filtered view (one with a preset) leaves out the Calendar page's own. */
export const layersFor = (presetLayers) => (presetLayers ? LAYERS.filter((layer) => !layer.calendarPageOnly) : LAYERS);

/** The name people read for a layer: the `meetings` layer holds Activities. */
export const layerLabel = (layer) => (layer.key === 'meetings' ? 'Activities' : layer.label);

export const DEFAULT_LAYERS = { meetings: true, timeOff: true, overtime: true, sorDates: true, dueDates: true, holidays: true };

/** The preset for the filtered views (HR's Time Off & Overtime tab, My Requests): no Meetings. */
export const TIME_OFF_OVERTIME_LAYERS = { meetings: false, timeOff: true, overtime: true, sorDates: false, dueDates: false, holidays: true };

const shared = {
  lineText: (e) => `${shortName(e.employee?.name)} · ${kindOf(e.kind)?.label ?? ''}`,
  hover: (e) => [e.title || styleOf(e).label, e.employee?.name, formatEntryTime(e)].filter(Boolean).join(' · '),
  when: formatEntryTime,
  people: (e) => [e.employee],
};

export const ENTRY_KINDS = {
  MEETING: {
    ...shared,
    lineText: (e) => e.title,
    people: (e) => [e.employee, e.details?.facilitator, ...(e.details?.participants ?? [])],
    layer: 'meetings',
    label: 'Meeting',
    icon: Users,
    chip: 'bg-teal-2 text-teal-11 border-teal-6',
    dot: 'bg-teal-9',
    bar: 'bg-teal-5',
    Detail: MeetingDetail,
    Actions: MeetingDetailActions,
  },
  SIL: {
    ...shared,
    layer: 'timeOff',
    label: 'SIL',
    icon: CalendarDays,
    chip: 'bg-green-2 text-green-11 border-green-6',
    dot: 'bg-green-9',
    bar: 'bg-green-5',
  },
  OFFSET: {
    ...shared,
    layer: 'timeOff',
    label: 'Offset',
    icon: CalendarClock,
    chip: 'bg-blue-2 text-blue-11 border-blue-6',
    dot: 'bg-blue-9',
    bar: 'bg-blue-5',
  },
  LWOP: {
    ...shared,
    layer: 'timeOff',
    label: 'LWOP',
    icon: CalendarOff,
    chip: 'bg-pink-2 text-pink-11 border-pink-6',
    dot: 'bg-pink-9',
    bar: 'bg-pink-5',
  },
  UNDERTIME: {
    ...shared,
    lineText: (e) => `${shortName(e.employee?.name)} undertime`,
    layer: 'timeOff',
    label: 'Undertime',
    icon: Hourglass,
    chip: 'bg-amber-2 text-amber-11 border-amber-6',
    dot: 'bg-amber-9',
    bar: 'bg-amber-5',
  },
  OVERTIME: {
    ...shared,
    lineText: (e) => `${shortName(e.employee?.name)} overtime`,
    layer: 'overtime',
    label: 'Overtime',
    icon: Timer,
    chip: 'bg-violet-2 text-violet-11 border-violet-6',
    dot: 'bg-violet-9',
    bar: 'bg-violet-5',
  },
  // A date Stage Field a Sales Flow marks "Show on Calendar" (#1197), e.g. Retention release date.
  SOR_DATE: {
    ...shared,
    lineText: (e) => e.title,
    people: () => null,
    layer: 'sorDates',
    label: 'SOR date',
    icon: CalendarCheck,
    chip: 'bg-orange-2 text-orange-11 border-orange-6',
    dot: 'bg-orange-9',
    bar: 'bg-orange-5',
    Detail: SorDateDetail,
  },
  // A Group Task's Due Date (#1840). It puts itself there; the GROUP_TASK Activity type is filed by hand.
  [DUE_KIND]: {
    ...shared,
    layer: 'dueDates',
    label: 'Due Date',
    icon: Flag,
    chip: 'bg-cyan-2 text-cyan-11 border-cyan-6',
    dot: 'bg-cyan-9',
    bar: 'bg-cyan-5',
    Detail: DueDateDetail,
    lineText: dueLineText,
    hover: (e) => `${dueLineText(e)} · Group Task Due Date`,
    when: taskStatusLabel,
    people: (e) => e.details?.members ?? [],
  },
  // A company holiday (company_holidays): one all-day entry for everyone.
  HOLIDAY: {
    ...shared,
    layer: 'holidays',
    label: 'Holiday',
    icon: Landmark,
    chip: 'bg-red-2 text-red-11 border-red-6',
    dot: 'bg-red-9',
    bar: 'bg-red-5',
    Detail: HolidayDetail,
    lineText: (e) => e.title,
    hover: (e) => `${e.title} · Holiday`,
    when: () => 'All day',
    people: () => null,
  },
};

/**
 * The four Activity types, each in its own colour. All four ride on kind
 * MEETING; the type is `details.activity_type`. Meeting keeps the original teal.
 *   text     the text colour alone (for buttons that draw their own fill)
 *   soft     the soft fill for a small time button
 *   pending  the dashed-border colour for a pending one
 */
export const ACTIVITY_TYPES = {
  MEETING: { icon: Users, ...ACTIVITY_COLORS.teal, label: 'Meeting' },
  ADMIN_TASK: { icon: ClipboardList, ...ACTIVITY_COLORS.indigo, label: 'Admin Task' },
  OPERATIONS_TASK: { icon: Wrench, ...ACTIVITY_COLORS.orange, label: 'Operations Task' },
  EVENT: { icon: PartyPopper, ...ACTIVITY_COLORS.plum, label: 'Event' },
  GROUP_TASK: { icon: ListChecks, ...ACTIVITY_COLORS.blue, label: 'Group Task' },
};

/**
 * Lays the names and colours HR set in Settings > Activities (#1064) over the four types, in place, so every
 * chip, dot, bar, filter and key that reads ACTIVITY_TYPES follows. `types` is settings.types.
 */
export function applyActivityTypeStyles(types) {
  for (const key of Object.keys(ACTIVITY_TYPES)) {
    const t = types?.[key];
    if (!t) continue;
    ACTIVITY_TYPES[key] = { ...ACTIVITY_TYPES[key], ...(ACTIVITY_COLORS[t.color] ?? ACTIVITY_COLORS.teal), label: t.name };
  }
}

/** The Activity type of an entry; entries without one are Meetings. */
export function activityTypeOf(entry) {
  const t = entry?.details?.activity_type;
  return ACTIVITY_TYPES[t] ? t : 'MEETING';
}

/**
 * What to draw for an entry: its kind's definition, with an Activity's own
 * type colours, label and icon laid over it. Null for an unregistered kind.
 */
export function styleOf(entry) {
  const def = kindOf(entry?.kind);
  // A finished task stays on its day, drawn quietly.
  if (def && isFinishedDue(entry)) return { ...def, chip: 'bg-mauve-2 text-muted-foreground border-mauve-6', dot: 'bg-mauve-8' };
  if (!def || entry.kind !== 'MEETING') return def;
  return { ...def, ...ACTIVITY_TYPES[activityTypeOf(entry)] };
}

/** The registered definition for a kind, or null for one this build does not know yet. */
export function kindOf(kind) {
  return ENTRY_KINDS[kind] ?? null;
}

/** The layer a kind belongs to, or null when unregistered. */
export function layerOf(kind) {
  return kindOf(kind)?.layer ?? null;
}

/** Entries whose layer is switched on. Kinds the client does not know are skipped. */
export function visibleEntries(entries, layers = DEFAULT_LAYERS, activityTypes = []) {
  return (entries ?? []).filter((entry) => {
    const layer = layerOf(entry.kind);
    if (layer === null || layers[layer] === false) return false;
    // The Activity type filter only touches Activities; none chosen shows them all.
    if (entry.kind === 'MEETING' && activityTypes.length > 0) return activityTypes.includes(activityTypeOf(entry));
    return true;
  });
}
