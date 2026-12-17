import { describe, expect, it } from 'vitest';
import { NO_CHOICES, bookedByDate, bookingItems, keptDates, pruneChoices, setDateVenue, toggleSkip, unresolvedCount, venueOfDate } from './bookedDates.js';

const instant = (d, t) => `${d}T${t}`;
const dates = ['2027-03-01', '2027-03-02', '2027-03-03'];

describe('booked dates', () => {
  it('asks about every date with the Venue it would use', () => {
    const choices = setDateVenue(NO_CHOICES, '2027-03-02', 'v2');
    const items = bookingItems({ dates, start: '09:00', end: '10:00', formVenueId: 'v1', choices, instant });
    expect(items.map((i) => [i.date, i.venueId])).toEqual([['2027-03-01', 'v1'], ['2027-03-02', 'v2'], ['2027-03-03', 'v1']]);
    expect(items[0]).toMatchObject({ startsAt: '2027-03-01T09:00', endsAt: '2027-03-01T10:00' });
  });

  it('asks about nothing without a Venue', () => {
    expect(bookingItems({ dates, start: '09:00', end: '10:00', formVenueId: '', choices: NO_CHOICES, instant })).toEqual([]);
  });

  it('skips a date and brings it back', () => {
    const skipped = toggleSkip(NO_CHOICES, '2027-03-02', true);
    expect(keptDates(dates, skipped)).toEqual(['2027-03-01', '2027-03-03']);
    expect(keptDates(dates, toggleSkip(skipped, '2027-03-02', false))).toEqual(dates);
  });

  it('puts a date back on the form Venue', () => {
    const moved = setDateVenue(NO_CHOICES, '2027-03-02', 'v2');
    expect(venueOfDate('2027-03-02', moved, 'v1')).toBe('v2');
    expect(venueOfDate('2027-03-02', setDateVenue(moved, '2027-03-02', ''), 'v1')).toBe('v1');
  });

  it('drops an answer about a Venue the date no longer uses, and counts the dates still to settle', () => {
    const rows = [
      { date: '2027-03-01', venueId: 'v1', holder: {} },
      { date: '2027-03-02', venueId: 'v1', holder: {} },
      { date: '2027-03-09', venueId: 'v1', holder: {} },
    ];
    const choices = setDateVenue(NO_CHOICES, '2027-03-02', 'v2');
    const booked = bookedByDate({ rows, dates, choices, formVenueId: 'v1' });
    expect([...booked.keys()]).toEqual(['2027-03-01']);
    expect(unresolvedCount(booked, toggleSkip(choices, '2027-03-01', true))).toBe(0);
    expect(unresolvedCount(booked, choices)).toBe(1);
  });

  it('forgets choices for dates the series no longer has', () => {
    const choices = setDateVenue(toggleSkip(NO_CHOICES, '2027-03-01', true), '2027-03-09', 'v2');
    expect(pruneChoices(choices, dates)).toEqual({ skipped: ['2027-03-01'], venues: {} });
    expect(pruneChoices(NO_CHOICES, dates)).toBe(NO_CHOICES);
  });
});
