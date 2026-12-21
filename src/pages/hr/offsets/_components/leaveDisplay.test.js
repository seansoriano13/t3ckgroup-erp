import { describe, expect, it } from 'vitest';
import { decidedAt, decidedDay, fmtHours, hoursOf, isOutRow, outWindow } from './leaveDisplay';

describe('fmtHours', () => {
  it('rounds float noise to at most 2 decimals', () => {
    expect(fmtHours(3.5999999999999996)).toBe(3.6);
    expect(fmtHours(1.23456)).toBe(1.23);
    expect(fmtHours(8)).toBe(8);
  });

  it('treats blank as zero', () => {
    expect(fmtHours(null)).toBe(0);
  });
});

describe('hoursOf', () => {
  it('shows filed undertime hours rounded (bug report: 3.5999999999999996 hrs)', () => {
    const h = hoursOf({ type: 'UNDERTIME', hours: 3.5999999999999996 });
    expect(h.requested).toBe(3.6);
    expect(h.granted).toBe(3.6);
    expect(h.changed).toBe(false);
  });

  it('rounds granted hours and still spots a real change', () => {
    const h = hoursOf({ type: 'OVERTIME', hours: 2.0000000001, approved_hours: 1.4999999999 });
    expect(h).toEqual({ requested: 2, granted: 1.5, changed: true });
  });

  it('shows the undertime hours HR approved when fewer than asked (#1526)', () => {
    expect(hoursOf({ type: 'UNDERTIME', hours: 2, approved_hours: 1.5 })).toEqual({ requested: 2, granted: 1.5, changed: true });
    expect(hoursOf({ type: 'UNDERTIME', hours: 2, approved_hours: 2 }).changed).toBe(false);
  });

  it('leaves SIL and LWOP at the hours asked for', () => {
    expect(hoursOf({ type: 'SIL', hours: 8, approved_hours: 4 }).changed).toBe(false);
  });
});

describe('decidedAt and decidedDay', () => {
  it('reads the HR processed time for SIL and LWOP rows, which have no updated_at', () => {
    const sil = { type: 'SIL', hr_processed_at: '2026-12-10T03:00:00+00:00' };
    expect(decidedAt(sil)).toBe('2026-12-10T03:00:00+00:00');
    expect(decidedDay(sil)).toBe('2026-12-10');
  });

  it('prefers updated_at where the table has it', () => {
    expect(decidedAt({ updated_at: '2026-12-11T01:00:00Z', hr_processed_at: '2026-12-10T01:00:00Z' })).toBe('2026-12-11T01:00:00Z');
  });

  it('groups by the Manila day, not the UTC day', () => {
    // 11:30 PM UTC on Dec 9 is 7:30 AM on Dec 10 in Manila.
    expect(decidedDay({ hr_processed_at: '2026-12-09T23:30:00Z' })).toBe('2026-12-10');
  });

  it('gives an empty day when nothing says when it was decided', () => {
    expect(decidedDay({})).toBe('');
  });
});

describe('outWindow and isOutRow', () => {
  it('uses Manila days, and rolls into the next month on the last day', () => {
    // 5 PM UTC on Nov 30 is 1 AM on Dec 1 in Manila.
    expect(outWindow(new Date('2026-11-30T17:00:00Z'))).toEqual({ today: '2026-12-01', tomorrow: '2026-12-02', end: '2026-12-03' });
    expect(outWindow(new Date('2026-12-31T03:00:00Z'))).toEqual({ today: '2026-12-31', tomorrow: '2027-01-01', end: '2027-01-02' });
  });

  it('counts approved LWOP as out, along with offset and SIL', () => {
    expect(isOutRow({ type: 'LWOP', status: 'APPROVED' })).toBe(true);
    expect(isOutRow({ type: 'SIL', status: 'APPROVED' })).toBe(true);
    expect(isOutRow({ type: 'OFFSET', status: 'APPROVED_OFFSET' })).toBe(true);
    expect(isOutRow({ type: 'OVERTIME', status: 'APPROVED' })).toBe(false);
    expect(isOutRow({ type: 'LWOP', status: 'PENDING' })).toBe(false);
  });
});
