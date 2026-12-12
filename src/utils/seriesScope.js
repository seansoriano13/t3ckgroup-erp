import { manilaDate } from '@/lib/manilaDate.js';
import { seriesDates } from './activitySeries.js';

/**
 * "This meeting only" or "This and the following" (#1602, spec #1584): which dates of a series a change reaches.
 * Dates are compared as Manila dates (ADR 0039). `dates` are the series' rows: { id, starts_at, status, series_changed }.
 */

const LIVE = ['PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED'];

/** The dates "this and the following" replaces: this day and later, still live, not started. */
export function liveFollowing(dates, startsAt, now = new Date()) {
  const from = manilaDate(startsAt);
  return (dates ?? []).filter((d) => LIVE.includes(d.status) && manilaDate(d.starts_at) >= from && new Date(d.starts_at) > now);
}

/** Those of them that were changed on their own: "this and the following" overwrites them. */
export const changedOnOwn = (following) => following.filter((d) => d.series_changed);

/** Later dates cancelled on their own: the new list leaves them out unless the person puts them back. */
export function cancelledOnOwn(dates, startsAt) {
  const from = manilaDate(startsAt);
  return (dates ?? []).filter((d) => d.status === 'CANCELLED' && d.series_changed && manilaDate(d.starts_at) >= from);
}

/**
 * What "this and the following" opens with (#1584 review). A date the rule gives between the chosen day and the series'
 * last live date, that the series does not have (it was skipped when filed, or cancelled on its own), starts
 * skipped, so saving never files it again. A later date that sits at its own Venue keeps it as that date's choice,
 * so the form's one Venue never replaces it silently. Returns { skipped: string[], venues: { [date]: venueId } }.
 * `rule` is the rule the form opens with (ending on the last live date); `homeVenueId` the chosen date's Venue.
 */
export function followingChoices({ rows, startsAt, rule, latest, homeVenueId = null, now = new Date(), gridFrom = null }) {
  const later = liveFollowing(rows, startsAt, now);
  const have = new Set(later.map((d) => manilaDate(d.starts_at)));
  const generated = rule ? seriesDates({ startDate: manilaDate(startsAt), rule, latest, gridFrom }).dates : [];
  const venues = {};
  for (const d of later) {
    const own = d.venue?.id ?? d.venue_id ?? null;
    if (own && own !== homeVenueId) venues[manilaDate(d.starts_at)] = own;
  }
  return { skipped: generated.filter((d) => !have.has(d)), venues };
}

/**
 * Where "this and the following" takes the series' rhythm from (#1663): the first date after the chosen day that was not
 * changed on its own, as a Manila date. The chosen date may have been moved off the rhythm ("this meeting only"); a
 * rule rebuilt from it would put every later date on another day, none would match, and saving would cancel them.
 * Null (build from the chosen date) when the series has no such date, or when the form's rule repeats in another
 * unit or spacing than the series does (a new rhythm starts at the chosen date).
 */
export function rhythmFrom({ rows, startsAt, series, rule }) {
  if (!series || !rule) return null;
  const every = Number(series.every ?? series.every_n ?? 1);
  if (rule.unit !== series.unit || Number(rule.every) !== every) return null;
  const from = manilaDate(startsAt);
  const next = (rows ?? [])
    .filter((d) => !d.series_changed && manilaDate(d.starts_at) > from)
    .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)))[0];
  return next ? manilaDate(next.starts_at) : null;
}

/** A date that has started offers only "this meeting only". */
export const followingAllowed = (startsAt, now = new Date()) => new Date(startsAt) > now;
