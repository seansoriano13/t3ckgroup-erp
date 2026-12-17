import { describe, it, expect } from 'vitest';
import { cancelledOnOwn, changedOnOwn, followingAllowed, followingChoices, liveFollowing, rhythmFrom } from './seriesScope.js';

const NOW = new Date('2027-03-01T00:00:00.000Z');
// Manila 09:00 on a day: 01:00 UTC.
const at = (ymd, status = 'APPROVED', changed = false) => ({ id: `${ymd}-${status}`, starts_at: `${ymd}T01:00:00.000Z`, status, series_changed: changed });

describe('liveFollowing', () => {
  const dates = [at('2027-03-02'), at('2027-03-09', 'PENDING_HR'), at('2027-03-16', 'CANCELLED'), at('2027-03-23', 'DECLINED'), at('2027-03-30', 'RETURNED', true)];
  it('takes this date and later live ones, and leaves earlier, cancelled and declined ones', () => {
    expect(liveFollowing(dates, '2027-03-09T01:00:00.000Z', NOW).map((d) => d.id)).toEqual(['2027-03-09-PENDING_HR', '2027-03-30-RETURNED']);
  });
  it('leaves out a date that has started', () => {
    expect(liveFollowing([at('2027-03-02')], '2027-03-02T01:00:00.000Z', new Date('2027-03-02T02:00:00.000Z'))).toEqual([]);
  });
  it('compares Manila days: 00:30 Manila belongs to its own day, not the day before in UTC', () => {
    const early = { id: 'e', starts_at: '2027-03-08T16:30:00.000Z', status: 'APPROVED' }; // 9 Mar 00:30 Manila
    expect(liveFollowing([early], '2027-03-09T01:00:00.000Z', NOW).map((d) => d.id)).toEqual(['e']);
    expect(liveFollowing([early], '2027-03-10T01:00:00.000Z', NOW)).toEqual([]);
  });
});

describe('changed and cancelled on their own', () => {
  it('lists the following dates changed on their own', () => {
    const following = liveFollowing([at('2027-03-09'), at('2027-03-16', 'APPROVED', true)], '2027-03-09T01:00:00.000Z', NOW);
    expect(changedOnOwn(following).map((d) => d.id)).toEqual(['2027-03-16-APPROVED']);
  });
  it('lists later dates cancelled on their own, and not the ones a split cancelled', () => {
    const dates = [at('2027-03-09'), at('2027-03-16', 'CANCELLED', true), at('2027-03-23', 'CANCELLED', false), at('2027-03-02', 'CANCELLED', true)];
    expect(cancelledOnOwn(dates, '2027-03-09T01:00:00.000Z').map((d) => d.id)).toEqual(['2027-03-16-CANCELLED']);
  });
});

describe('followingChoices', () => {
  const rule = { unit: 'week', every: 1, weekdays: [2], ends: { kind: 'on', date: '2027-03-30' } };
  const venued = (ymd, venueId) => ({ ...at(ymd), venue: { id: venueId } });
  it('starts skipped the dates the rule gives that the series lacks, and a date cancelled on its own', () => {
    const rows = [at('2027-03-02'), at('2027-03-16', 'CANCELLED', true), at('2027-03-23'), at('2027-03-30')]; // 9 Mar was never filed
    const { skipped } = followingChoices({ rows, startsAt: '2027-03-02T01:00:00.000Z', rule, latest: '2027-12-31', now: NOW });
    expect(skipped).toEqual(['2027-03-09', '2027-03-16']);
  });
  it('keeps a later date at its own Venue as that date\'s choice, and the home Venue as the form\'s', () => {
    const rows = [venued('2027-03-02', 'a'), venued('2027-03-09', 'b'), venued('2027-03-16', 'a'), venued('2027-03-23', 'a'), venued('2027-03-30', 'a')];
    const { venues, skipped } = followingChoices({ rows, startsAt: '2027-03-02T01:00:00.000Z', rule, latest: '2027-12-31', homeVenueId: 'a', now: NOW });
    expect(venues).toEqual({ '2027-03-09': 'b' });
    expect(skipped).toEqual([]);
  });
  it('is empty with no rule', () => {
    expect(followingChoices({ rows: [at('2027-03-02')], startsAt: '2027-03-02T01:00:00.000Z', rule: null, now: NOW })).toEqual({ skipped: [], venues: {} });
  });
});

describe('rhythmFrom (#1663)', () => {
  const monthly = { unit: 'month', every: 1, ends: { kind: 'on', date: '2027-06-15' } };
  const series = { unit: 'month', every_n: 1 };
  // Every 15th; 15 Mar was moved to the 16th on its own.
  const rows = [at('2027-02-15'), at('2027-03-16', 'APPROVED', true), at('2027-04-15'), at('2027-05-15'), at('2027-06-15')];
  it('is the first later date that was not changed on its own', () => {
    expect(rhythmFrom({ rows, startsAt: '2027-03-16T01:00:00.000Z', series, rule: monthly })).toBe('2027-04-15');
  });
  it('is null when the form repeats in another unit or spacing than the series', () => {
    expect(rhythmFrom({ rows, startsAt: '2027-03-16T01:00:00.000Z', series, rule: { ...monthly, unit: 'week' } })).toBeNull();
    expect(rhythmFrom({ rows, startsAt: '2027-03-16T01:00:00.000Z', series, rule: { ...monthly, every: 2 } })).toBeNull();
  });
  it('is null with no later date to go by', () => {
    expect(rhythmFrom({ rows, startsAt: '2027-06-15T01:00:00.000Z', series, rule: monthly })).toBeNull();
  });
  it('lets "this and the following" match every later date of a series whose chosen date was moved', () => {
    const gridFrom = rhythmFrom({ rows, startsAt: '2027-03-16T01:00:00.000Z', series, rule: monthly });
    const { skipped } = followingChoices({ rows, startsAt: '2027-03-16T01:00:00.000Z', rule: monthly, latest: '2027-12-31', now: NOW, gridFrom });
    expect(skipped).toEqual([]);
  });
});

describe('followingAllowed', () => {
  it('is true only before the date starts', () => {
    expect(followingAllowed('2027-03-09T01:00:00.000Z', NOW)).toBe(true);
    expect(followingAllowed('2027-02-01T01:00:00.000Z', NOW)).toBe(false);
  });
});
