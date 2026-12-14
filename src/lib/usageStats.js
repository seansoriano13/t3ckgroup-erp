// The Usage tab's statistics, worked out in the browser from the two database reads
// (usage_overview and usage_module_actions). Pure functions: no fetching, no React.
// A day is a Manila day as `YYYY-MM-DD` (ADR 0039).
import { addDays, differenceInCalendarDays } from "date-fns";
import { manilaDate, parseManilaDate } from "./manilaDate";

/** How long the database keeps page visits (page_visits_cleanup deletes older rows). */
export const USAGE_KEPT_DAYS = 90;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const nf0 = new Intl.NumberFormat("en-US");
const nf1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** A whole count with thousands commas: 1,284. */
export const formatCount = (n) => nf0.format(Math.round(Number(n) || 0));
/** At most one decimal: 4.2. */
export const formatOneDecimal = (n) => nf1.format(Number(n) || 0);
/** A fraction as a whole percent: 0.563 → 56%. */
export const formatPercent = (fraction) => `${Math.round((Number(fraction) || 0) * 100)}%`;

/** How many days a range holds, both ends counted. */
export function rangeLength({ from, to }) {
  return differenceInCalendarDays(parseManilaDate(to), parseManilaDate(from)) + 1;
}

/** The same number of days just before the range: what the range is compared with. */
export function previousRange(range) {
  const n = rangeLength(range);
  const prevTo = manilaDate(addDays(parseManilaDate(range.from), -1));
  const prevFrom = manilaDate(addDays(parseManilaDate(range.from), -n));
  return { from: prevFrom, to: prevTo };
}

/**
 * Whether the database still holds every day of the previous range. Older days are deleted, so a
 * comparison with them would show a fall that never happened.
 */
export function previousRangeIsKept(range, today) {
  const oldestKept = manilaDate(addDays(parseManilaDate(today), -USAGE_KEPT_DAYS));
  return previousRange(range).from >= oldestKept;
}

/** Monday = 0 … Sunday = 6, for a `YYYY-MM-DD`. Read from the date's own numbers, so no time zone moves it. */
export function weekdayIndex(day) {
  const [y, m, d] = String(day).slice(0, 10).split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** The change from `previous` to `current` as a fraction (0.12 = up 12%), or null when there is nothing to compare with. */
export function percentChange(current, previous) {
  if (previous == null || current == null || !Number.isFinite(previous) || previous === 0) return null;
  return (current - previous) / previous;
}

// Buckets for "How often people came": days active in the range. A bucket past the range's length is
// dropped, and the last one ends at the range's length.
const ENGAGEMENT_BUCKETS = [
  { min: 0, max: 0 },
  { min: 1, max: 1 },
  { min: 2, max: 3 },
  { min: 4, max: 7 },
  { min: 8, max: 14 },
  { min: 15, max: 30 },
  { min: 31, max: 90 },
];

function bucketLabel(min, max) {
  if (min === 0) return "Not active";
  if (min === max) return `${min} day${min === 1 ? "" : "s"}`;
  return `${min}–${max} days`;
}

/** People per bucket of days active in the range. */
export function engagementBuckets(people, days) {
  return ENGAGEMENT_BUCKETS.filter((b) => b.min <= days).map((b) => {
    const max = Math.min(b.max, days);
    const count = people.filter((p) => {
      const n = Number(p.days) || 0;
      return n >= b.min && n <= max;
    }).length;
    return { key: `${b.min}-${max}`, label: bucketLabel(b.min, max), min: b.min, max, people: count };
  });
}

/** Active people and everyone, per department, highest share first. */
export function departmentAdoption(people) {
  const byDept = new Map();
  for (const p of people) {
    const name = p.department || "No department";
    const row = byDept.get(name) ?? { department: name, active: 0, total: 0, visits: 0 };
    row.total += 1;
    if ((Number(p.days) || 0) > 0) row.active += 1;
    row.visits += Number(p.visits) || 0;
    byDept.set(name, row);
  }
  return [...byDept.values()]
    .map((r) => ({ ...r, share: r.total ? r.active / r.total : 0 }))
    .sort((a, b) => b.share - a.share || b.active - a.active || a.department.localeCompare(b.department));
}

/** Average active people per weekday, Monday first. A weekday the range does not reach has no average. */
export function weekdayAverages(days) {
  const sums = WEEKDAYS.map(() => ({ total: 0, count: 0 }));
  for (const d of days) {
    const i = weekdayIndex(d.day);
    sums[i].total += Number(d.people) || 0;
    sums[i].count += 1;
  }
  return WEEKDAYS.map((weekday, i) => ({
    weekday,
    average: sums[i].count ? sums[i].total / sums[i].count : null,
    days: sums[i].count,
  }));
}

/**
 * Every headline number and chart series the Usage tab shows, from one usage_overview result.
 *
 *   activePeople   different people who opened the app at least once in the range
 *   totalPeople    everyone the overview lists (every current employee, plus a former one who visited)
 *   adoption       activePeople ÷ totalPeople
 *   avgDaily       average active people per day (DAU)
 *   weeklyActive   different people in the range's last 7 days (WAU); null when the range is shorter
 *   stickiness     avgDaily ÷ activePeople: on an average day, the share of the range's active people who came
 *   totalVisits    page visits in the range
 *   visitsPerPerson totalVisits ÷ activePeople
 *   peak           the busiest day ({ day, people }), the latest one on a tie; null when no one came
 */
export function summarizeUsage(overview, range) {
  const days = overview?.days ?? [];
  const people = overview?.people ?? [];
  const length = rangeLength(range);

  const everyone = new Set();
  for (const d of days) for (const id of d.person_ids ?? []) everyone.add(id);
  const activePeople = everyone.size;
  const totalPeople = people.length;

  const dayCount = days.length || length;
  const peopleDays = days.reduce((sum, d) => sum + (Number(d.people) || 0), 0);
  const avgDaily = dayCount ? peopleDays / dayCount : 0;

  let weeklyActive = null;
  if (days.length >= 7) {
    const lastWeek = new Set();
    for (const d of days.slice(-7)) for (const id of d.person_ids ?? []) lastWeek.add(id);
    weeklyActive = lastWeek.size;
  }

  let peak = null;
  for (const d of days) {
    const n = Number(d.people) || 0;
    if (n > 0 && (!peak || n >= peak.people)) peak = { day: d.day, people: n };
  }

  const totalVisits = people.reduce((sum, p) => sum + (Number(p.visits) || 0), 0);

  return {
    activePeople,
    totalPeople,
    adoption: totalPeople ? activePeople / totalPeople : 0,
    avgDaily,
    weeklyActive,
    stickiness: activePeople ? avgDaily / activePeople : 0,
    totalVisits,
    visitsPerPerson: activePeople ? totalVisits / activePeople : 0,
    inactivePeople: Math.max(0, totalPeople - people.filter((p) => (Number(p.days) || 0) > 0).length),
    peak,
    daily: days.map((d) => ({ day: d.day, people: Number(d.people) || 0, personIds: d.person_ids ?? [] })),
    weekdays: weekdayAverages(days),
    engagement: engagementBuckets(people, length),
    departments: departmentAdoption(people),
  };
}

/** "Actions per module": totals per module (largest first) and the total per day, with each module's share of it. */
export function summarizeModuleActions({ modules = [], counts = [] }, range) {
  const totals = new Map(modules.map((m) => [m, 0]));
  const perDay = new Map();
  for (const c of counts) {
    const n = Number(c.actions) || 0;
    totals.set(c.module, (totals.get(c.module) ?? 0) + n);
    const day = perDay.get(c.day) ?? { total: 0, byModule: {} };
    day.total += n;
    day.byModule[c.module] = (day.byModule[c.module] ?? 0) + n;
    perDay.set(c.day, day);
  }
  const daily = [];
  for (let d = range.from; d <= range.to; d = manilaDate(addDays(parseManilaDate(d), 1))) {
    const row = perDay.get(d);
    daily.push({ day: d, actions: row?.total ?? 0, byModule: row?.byModule ?? {} });
  }
  const order = new Map(modules.map((m, i) => [m, i]));
  const byModule = [...totals]
    .map(([module, total]) => ({ module, total }))
    .sort((a, b) => b.total - a.total || (order.get(a.module) ?? 99) - (order.get(b.module) ?? 99));
  const total = byModule.reduce((sum, m) => sum + m.total, 0);
  return { byModule, daily, total, modules };
}
