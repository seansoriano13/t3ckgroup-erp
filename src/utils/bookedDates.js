/**
 * Booked dates of a repeating Activity (#1597, spec #1584): which dates of a series clash with a Venue, and what
 * the person chose for each (skip it, or another Venue for that date only). Plain data in, plain data out.
 *
 * `choices` is { skipped: string[], venues: { [date]: venueId } }. The Venue of a date is its own pick, else the
 * form's Venue. The database rule still decides when the series is filed (ADR 0038); this only helps the person
 * fix the clashes first.
 */

export const NO_CHOICES = { skipped: [], venues: {} };

/** The Venue a date would use. */
export const venueOfDate = (date, choices, formVenueId) => choices.venues[date] || formVenueId || '';

/** The dates still being filed: the series' dates less the skipped ones. */
export const keptDates = (dates, choices) => dates.filter((d) => !choices.skipped.includes(d));

/**
 * What to ask the database: one item per date, with the Venue it would use. `instant(date, 'HH:MM')` turns a
 * Manila date and time into an instant (meetingDraft.js manilaInstant).
 */
export function bookingItems({ dates, start, end, formVenueId, choices, instant }) {
  return dates
    .map((date) => ({ date, startsAt: instant(date, start), endsAt: instant(date, end), venueId: venueOfDate(date, choices, formVenueId) }))
    .filter((i) => i.venueId);
}

/**
 * The booked dates that still need an answer: the rows the database returned, less those whose Venue has since
 * changed (an answer to an older question) and those the person skipped. Returns a Map of date to row.
 */
export function bookedByDate({ rows, dates, choices, formVenueId }) {
  const inList = new Set(dates);
  const booked = new Map();
  for (const row of rows ?? []) {
    if (!inList.has(row.date)) continue;
    if (row.venueId !== venueOfDate(row.date, choices, formVenueId)) continue;
    booked.set(row.date, row);
  }
  return booked;
}

/** How many booked dates are neither skipped nor moved yet: while it is above zero the series cannot be sent. */
export const unresolvedCount = (booked, choices) => [...booked.keys()].filter((d) => !choices.skipped.includes(d)).length;

/** The choices cleaned to the dates the series has now (the rule or the date changed), or the same object if nothing went. */
export function pruneChoices(choices, dates) {
  const inList = new Set(dates);
  const skipped = choices.skipped.filter((d) => inList.has(d));
  const venueDates = Object.keys(choices.venues).filter((d) => inList.has(d));
  if (skipped.length === choices.skipped.length && venueDates.length === Object.keys(choices.venues).length) return choices;
  return { skipped, venues: Object.fromEntries(venueDates.map((d) => [d, choices.venues[d]])) };
}

export const toggleSkip = (choices, date, skip) => ({
  ...choices,
  skipped: skip ? [...new Set([...choices.skipped, date])] : choices.skipped.filter((d) => d !== date),
});

/** `venueId` empty puts the date back on the form's Venue. */
export function setDateVenue(choices, date, venueId) {
  const venues = { ...choices.venues };
  if (venueId) venues[date] = venueId;
  else delete venues[date];
  return { ...choices, venues };
}
