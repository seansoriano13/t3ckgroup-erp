import { describe, it, expect } from 'vitest';
import { cancelledOnOwn, changedOnOwn, followingAllowed, liveFollowing } from './seriesScope.js';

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

describe('followingAllowed', () => {
  it('is true only before the date starts', () => {
    expect(followingAllowed('2027-03-09T01:00:00.000Z', NOW)).toBe(true);
    expect(followingAllowed('2027-02-01T01:00:00.000Z', NOW)).toBe(false);
  });
});
