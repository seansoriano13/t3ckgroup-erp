/**
 * Repeating Activities (#1592, spec #1584): the rule, the dates it makes, and the rule in words.
 *
 * Every date is a Manila date as `YYYY-MM-DD` (ADR 0039), worked out with plain calendar arithmetic, so the
 * browser's own time zone never moves a Monday to a Sunday. The database files exactly the list it is sent and
 * checks each date with the rules every Activity already has; this file is the one place the list is made.
 *
 * A rule is { unit: 'day' | 'week' | 'month', every, weekdays, ends }:
 *   every      1 to 99: every N days, weeks or months
 *   weekdays   ISO week days (1 = Monday ... 7 = Sunday); only a weekly rule uses them
 *   ends       { kind: 'on', date } (the last date it may fall on) or { kind: 'after', count } (how many dates)
 */

const DAY_MS = 86_400_000;

/** The most dates one series can hold. The database holds the same limit. */
export const MAX_SERIES_DATES = 400;

export const WEEKDAYS = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 7, short: 'Sun', long: 'Sunday' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const format = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (ymd) => String(ymd).slice(0, 10).split('-').map(Number);
const dayNumber = (ymd) => {
  const [y, m, d] = parts(ymd);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
const fromDayNumber = (n) => {
  const t = new Date(n * DAY_MS);
  return format(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
};
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 1 = Monday ... 7 = Sunday, for a plain `YYYY-MM-DD`. */
export const isoWeekday = (ymd) => {
  const [y, m, d] = parts(ymd);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
};

/**
 * What the form's Repeat control holds. `mode` is the pick in the first box; the rest is only read for the
 * mode that uses it. The first date is not in here: it is the form's own date.
 */
export const INITIAL_REPEAT = { mode: 'NONE', every: 1, unit: 'day', weekdays: [], endKind: 'after', endDate: '', endCount: 8 };

/**
 * The Repeat control for a saved series (#1602), for "this and the following": the series' own rule, ending on
 * `lastDate` (its last live date: a count no longer fits once dates were skipped, cancelled or moved).
 */
export function repeatFromSeries(series, lastDate) {
  const base = { ...INITIAL_REPEAT, endKind: 'on', endDate: lastDate ?? '' };
  if (!series) return base;
  const every = Math.max(1, Number(series.every ?? series.every_n ?? 1));
  const weekdays = series.unit === 'week' ? [...(series.weekdays ?? [])].map(Number).sort((a, b) => a - b) : [];
  if (every === 1 && series.unit === 'day') return { ...base, mode: 'DAILY' };
  if (every === 1 && series.unit === 'week') return { ...base, mode: 'WEEKLY', weekdays };
  if (every === 1 && series.unit === 'month') return { ...base, mode: 'MONTHLY' };
  return { ...base, mode: 'CUSTOM', every, unit: series.unit, weekdays };
}

/** The form's Repeat control as a rule, or null while nothing repeats. */
export function ruleFromRepeat(repeat) {
  if (!repeat || repeat.mode === 'NONE') return null;
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month' }[repeat.mode] ?? repeat.unit;
  const every = repeat.mode === 'CUSTOM' ? Number(repeat.every) : 1;
  return {
    unit,
    every,
    weekdays: unit === 'week' ? repeat.weekdays ?? [] : [],
    ends: repeat.endKind === 'on' ? { kind: 'on', date: repeat.endDate } : { kind: 'after', count: Number(repeat.endCount) },
  };
}

/** A rule's week days, sorted and with no repeats; a weekly rule with none repeats on the first date's week day. */
const weekdaysOf = (rule, startDate) => {
  const chosen = [...new Set((rule.weekdays ?? []).map(Number))].filter((w) => w >= 1 && w <= 7).sort((a, b) => a - b);
  return chosen.length ? chosen : [isoWeekday(startDate)];
};

/**
 * The dates a rule makes from its first date, oldest first.
 * `latest` is the last date an Activity can be on (one year ahead); no date falls after it.
 * Returns { dates, capped }: `capped` is true when the one-year limit cut the series short of its own end.
 * A weekly rule starts on the first chosen week day on or after `startDate`.
 * `gridFrom` (#1663, "this and the following"): a date the series' rhythm already falls on. The day number, week
 * spacing or day spacing then comes from it instead of from `startDate`, and `startDate` itself stays the first date
 * even when it is off that rhythm (a date that was moved on its own).
 */
export function seriesDates({ startDate, rule, latest, gridFrom = null }) {
  const none = { dates: [], capped: false };
  if (!rule || !/^\d{4}-\d{2}-\d{2}$/.test(String(startDate ?? ''))) return none;
  const every = Math.max(1, Math.min(99, Math.trunc(Number(rule.every) || 1)));
  const ends = rule.ends ?? {};
  const maxCount = ends.kind === 'after' ? Math.max(0, Math.min(MAX_SERIES_DATES, Math.trunc(Number(ends.count) || 0))) : MAX_SERIES_DATES;
  const endDate = ends.kind === 'on' && /^\d{4}-\d{2}-\d{2}$/.test(String(ends.date ?? '')) ? ends.date : null;
  if (ends.kind === 'on' && !endDate) return none;
  if (maxCount === 0) return none;

  const dates = [];
  let capped = false;
  // true = keep going; false = the series is over (its own end, or the one-year limit)
  const take = (ymd) => {
    if (ymd < startDate) return true;
    if (endDate && ymd > endDate) return false;
    if (latest && ymd > latest) {
      capped = true;
      return false;
    }
    if (dates.length >= maxCount) return false;
    dates.push(ymd);
    return dates.length < maxCount;
  };

  const start = dayNumber(startDate);
  const pattern = gridFrom && /^\d{4}-\d{2}-\d{2}$/.test(String(gridFrom)) ? String(gridFrom).slice(0, 10) : startDate;
  // The first step of the rhythm on or before `startDate`, `step` apart from `from` (same units as `to`).
  const alignTo = (from, to, step) => (from > to ? from - Math.ceil((from - to) / step) * step : from + Math.floor((to - from) / step) * step);
  if (rule.unit === 'day') {
    const first = alignTo(dayNumber(pattern), start, every);
    for (let k = 0; k < 4000; k++) if (!take(fromDayNumber(first + k * every))) break;
  } else if (rule.unit === 'week') {
    const days = weekdaysOf(rule, pattern);
    const startMonday = start - (isoWeekday(startDate) - 1);
    const monday = alignTo(dayNumber(pattern) - (isoWeekday(pattern) - 1), startMonday, every * 7);
    outer: for (let w = 0; w < 1200; w++) {
      for (const wd of days) {
        const ymd = fromDayNumber(monday + w * every * 7 + (wd - 1));
        if (ymd < startDate) continue;
        if (!take(ymd)) break outer;
      }
    }
  } else if (rule.unit === 'month') {
    const [y0, m0] = parts(startDate);
    const [py, pm, day] = parts(pattern);
    const firstIndex = alignTo(py * 12 + (pm - 1), y0 * 12 + (m0 - 1), every);
    for (let k = 0; k < 1200; k++) {
      const index = firstIndex + k * every;
      const y = Math.floor(index / 12);
      const m = (index % 12) + 1;
      // A month without that day number is skipped; the series does not move to another day.
      if (day > daysInMonth(y, m)) {
        const first = format(y, m, 1);
        if ((endDate && first > endDate) || (latest && first > latest)) break;
        continue;
      }
      if (!take(format(y, m, day))) break;
    }
  } else {
    return none;
  }
  // #1663: the chosen date stays first, even off the series' rhythm.
  if (pattern !== startDate && dates[0] !== startDate && !(endDate && startDate > endDate)) {
    dates.unshift(startDate);
    if (dates.length > maxCount) dates.pop();
  }
  return { dates, capped };
}

const ordinal = (n) => {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
};

const list = (words) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/** "30 Mar 2027" for a plain `YYYY-MM-DD`. */
export const dateWords = (ymd) => {
  const [y, m, d] = parts(ymd);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

/**
 * The rule in words, for the form and for "Repeats: ...": "Every day", "Every Monday and Wednesday until 30 Mar 2027",
 * "Every 2 weeks on Friday, 8 times", "Every month on the 15th". `startDate` is the first date (a monthly rule
 * repeats its day number; a weekly one with no days repeats its week day).
 */
export function describeRule(rule, startDate) {
  if (!rule) return '';
  const every = Math.max(1, Math.trunc(Number(rule.every) || 1));
  let head;
  if (rule.unit === 'day') {
    head = every === 1 ? 'Every day' : `Every ${every} days`;
  } else if (rule.unit === 'week') {
    const names = weekdaysOf(rule, startDate ?? '2000-01-03').map((w) => WEEKDAYS[w - 1].long);
    head = every === 1 ? `Every ${list(names)}` : `Every ${every} weeks on ${list(names)}`;
  } else {
    const dayNumberText = startDate ? ` on the ${ordinal(parts(startDate)[2])}` : '';
    head = every === 1 ? `Every month${dayNumberText}` : `Every ${every} months${dayNumberText}`;
  }
  const ends = rule.ends ?? {};
  if (ends.kind === 'on' && ends.date) return `${head} until ${dateWords(ends.date)}`;
  if (ends.kind === 'after' && ends.count) return `${head}, ${ends.count} ${Number(ends.count) === 1 ? 'time' : 'times'}`;
  return head;
}

/** A series row as the database holds it (calendar details or `activity_series`) back into a rule. */
export function ruleFromSeries(series) {
  if (!series) return null;
  return {
    unit: series.unit,
    every: series.every ?? series.every_n ?? 1,
    weekdays: series.weekdays ?? [],
    ends: series.ends_on ? { kind: 'on', date: String(series.ends_on).slice(0, 10) } : { kind: 'after', count: series.ends_after },
  };
}

/** The rule of a saved series in words, or '' when there is none. */
export function describeSeries(series) {
  return series ? describeRule(ruleFromSeries(series), series.starts_on) : '';
}

/** The rule as the filing function takes it. */
export function ruleParams(rule) {
  return {
    p_unit: rule.unit,
    p_every: Math.max(1, Math.trunc(Number(rule.every) || 1)),
    p_weekdays: rule.unit === 'week' ? (rule.weekdays ?? []) : [],
    p_ends_on: rule.ends?.kind === 'on' ? rule.ends.date : null,
    p_ends_after: rule.ends?.kind === 'after' ? Math.trunc(Number(rule.ends.count)) : null,
  };
}

/**
 * What stops a rule from making a series, in plain words, or null. `dates` is what `seriesDates` made.
 * The form shows this under the Repeat control and holds Send back while it is set.
 * `allowOne` (#1602, "this and the following" on the last date) lets the rule make a single date: the database files it
 * as one Activity.
 */
export function ruleProblem(rule, { dates, startDate, allowOne = false }) {
  if (!rule) return null;
  const ends = rule.ends ?? {};
  if (!(Number(rule.every) >= 1 && Number(rule.every) <= 99)) return 'Repeat every 1 to 99 days, weeks or months.';
  if (ends.kind === 'on') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ends.date ?? ''))) return 'Choose the date the series ends on.';
    if (ends.date < startDate) return 'The series cannot end before it starts.';
  } else if (!(Number(ends.count) >= 1)) {
    return 'Say how many times it repeats.';
  } else if (Number(ends.count) > MAX_SERIES_DATES) {
    return `A series can repeat at most ${MAX_SERIES_DATES} times.`;
  }
  if (rule.unit === 'week' && (rule.weekdays ?? []).length === 0) return 'Pick at least one week day.';
  if (dates.length < (allowOne ? 1 : 2)) {
    return allowOne ? 'This makes no date. Pick a later end.' : 'This makes only one date. Pick a later end, or file it as a single Activity.';
  }
  return null;
}
