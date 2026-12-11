/**
 * The Activity banner's state (spec #1584, #1594). One pure function of
 * (now, my approved Activities today, the ones I dismissed), so no real clock is needed to test it.
 *
 *   soon  from 15 minutes before the start: "Starts in N min"
 *   now   from the start to the end:        "Happening now"
 *   next  after an Activity has ended, while another starts later today and its 15 minutes
 *         have not begun: "Next at <time>"
 *
 * Several at the same time: the soonest is shown and `more` counts the rest. Dismissing hides
 * one Activity (one day row) only.
 */
export const SOON_MS = 15 * 60_000;

const at = (v) => new Date(v).getTime();
const bySoonest = (a, b) => at(a.starts_at) - at(b.starts_at) || at(a.ends_at) - at(b.ends_at);

/** @returns {{ kind: 'soon'|'now'|'next', activity: object, minutes: number|null, more: number } | null} */
export function activityBannerState(now, activities, dismissed = []) {
  const t = at(now);
  const hidden = new Set(dismissed);
  const all = (activities ?? []).filter((a) => a?.starts_at && a?.ends_at);
  const shown = all.filter((a) => !hidden.has(a.day_id)).sort(bySoonest);

  const active = shown.filter((a) => t >= at(a.starts_at) - SOON_MS && t < at(a.ends_at));
  if (active.length > 0) {
    const [first, ...rest] = active;
    const started = t >= at(first.starts_at);
    return {
      kind: started ? 'now' : 'soon',
      activity: first,
      minutes: started ? null : Math.ceil((at(first.starts_at) - t) / 60_000),
      more: rest.length,
    };
  }

  // "Next at" waits for something to have ended today, and for the next one's 15 minutes to begin.
  const somethingEnded = all.some((a) => at(a.ends_at) <= t);
  if (!somethingEnded) return null;
  const later = shown.filter((a) => at(a.starts_at) - SOON_MS > t);
  if (later.length === 0) return null;
  const [first, ...rest] = later;
  return {
    kind: 'next',
    activity: first,
    minutes: null,
    more: rest.filter((a) => at(a.starts_at) === at(first.starts_at)).length,
  };
}
