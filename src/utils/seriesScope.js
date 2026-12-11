import { manilaDate } from '@/lib/manilaDate.js';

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

/** A date that has started offers only "this meeting only". */
export const followingAllowed = (startsAt, now = new Date()) => new Date(startsAt) > now;
