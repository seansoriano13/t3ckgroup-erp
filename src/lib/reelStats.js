// The Reels tab's statistics, worked out in the browser from release_reel_report. Pure functions.
import { addDays } from "date-fns";
import { manilaDate, parseManilaDate } from "./manilaDate";

export const TENTHS = 10;

/** How a view was opened, in the words the tab uses. */
export const SOURCE_LABELS = {
  whats_new: "What's New",
  dashboard: "Dashboard card",
  release_notes: "Release Notes page",
  help: "Help page",
  page_help: "The ? on a page",
  next: "Another reel",
  notification: "A notice",
  link: "A copied link",
};

const share = (part, whole) => (whole > 0 ? part / whole : 0);
const tenthsOf = (parts) => Array.from({ length: TENTHS }, (_, i) => Boolean(Number(parts) & (1 << i)));
/** How much of the reel one person has seen, as a fraction. */
export const watchedShare = (parts) => tenthsOf(parts).filter(Boolean).length / TENTHS;
const average = (numbers) => (numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : 0);

/** A reel that is no longer in the app still has its numbers; its id is all that is left of its name. */
const titleOf = (id) => id.charAt(0).toUpperCase() + id.slice(1).replaceAll("-", " ");

/** Every Manila day from the first to the last, with who watched. Empty when nobody has. */
function everyDay(days, { from, to }) {
  if (days.length === 0) return [];
  const byDay = new Map(days.map((d) => [d.day, d.person_ids]));
  const out = [];
  for (let day = from ?? days[0].day; day <= to; day = manilaDate(addDays(parseManilaDate(day), 1))) {
    const personIds = byDay.get(day) ?? [];
    out.push({ day, people: personIds.length, personIds });
  }
  return out;
}

/**
 * Everything the tab shows. `reels` are the ones in the app, in order; `range` is `{ from, to }` in
 * Manila days (`from` null: from the start).
 */
export function summarizeReels(report, reels, range) {
  const { people, watches, sources, offers, counts, days } = report;
  const staff = people.length;
  const inApp = new Set(reels.map((r) => r.id));
  const known = [
    ...reels.map((r) => ({ id: r.id, title: r.title, seconds: r.script.end })),
    ...[...new Set([...watches, ...counts].map((x) => x.reel))].filter((id) => !inApp.has(id)).map((id) => ({ id, title: titleOf(id), retired: true })),
  ];

  const perReel = known.map((reel) => {
    const seen = watches.filter((w) => w.reel === reel.id);
    const count = counts.find((c) => c.reel === reel.id) ?? {};
    return {
      ...reel,
      people: seen.length,
      share: share(seen.length, staff),
      views: seen.reduce((n, w) => n + Number(w.views), 0),
      finished: seen.filter((w) => w.finished).length,
      watched: average(seen.map((w) => watchedShare(w.parts))),
      sound: seen.filter((w) => w.sound).length,
      openedPage: seen.filter((w) => w.opened_page).length,
      comments: Number(count.comments) || 0,
      saves: Number(count.saves) || 0,
      shares: Number(count.shares) || 0,
      // Of the people who opened it, how many saw each tenth.
      tenths: Array.from({ length: TENTHS }, (_, i) => {
        const n = seen.filter((w) => tenthsOf(w.parts)[i]).length;
        return { tenth: i, people: n, share: share(n, seen.length) };
      }),
    };
  });

  const offered = (place) => {
    const at = offers.filter((o) => o.place === place);
    const shown = new Set(at.map((o) => o.person)).size;
    const watched = new Set(at.filter((o) => o.watched).map((o) => o.person)).size;
    return { place, shown, watched, share: share(watched, shown) };
  };

  const views = new Map();
  for (const s of sources) views.set(s.source, (views.get(s.source) ?? 0) + Number(s.views));

  const roster = people.map((person) => {
    const mine = watches.filter((w) => w.person === person.id && inApp.has(w.reel));
    return {
      ...person,
      watched: mine.length,
      finished: mine.filter((w) => w.finished).length,
      last: mine.reduce((latest, w) => (!latest || w.last_at > latest ? w.last_at : latest), null),
    };
  });

  const watchers = new Set(watches.map((w) => w.person));
  const total = (key) => perReel.reduce((n, r) => n + r[key], 0);
  return {
    staff,
    watchers: watchers.size,
    adoption: share(watchers.size, staff),
    finishedShare: share(watches.filter((w) => w.finished).length, watches.length),
    watchedShare: average(watches.map((w) => watchedShare(w.parts))),
    comments: total("comments"),
    saves: total("saves"),
    shares: total("shares"),
    offers: [offered("whats_new"), offered("dashboard")],
    sources: [...views].map(([source, n]) => ({ source, label: SOURCE_LABELS[source] ?? source, views: n })).sort((a, b) => b.views - a.views),
    reels: perReel,
    roster,
    daily: everyDay(days, range),
  };
}
