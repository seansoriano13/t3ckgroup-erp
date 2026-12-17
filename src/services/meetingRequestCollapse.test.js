import { describe, expect, it } from 'vitest';
import { collapseSeries } from './meetingRequestService';

/** #1584 review: My Activities lists a series once, and its row acts on the date whose status it shows. */
const NOW = new Date('2031-03-10T00:00:00Z');
const date = (n, status, over = {}) => ({
  id: `d${n}`, series_id: 's1', status, purpose: 'Stand-up', starts_at: `2031-03-${10 + n}T01:00:00Z`, ends_at: `2031-03-${10 + n}T02:00:00Z`, ...over,
});

describe('collapseSeries', () => {
  it('shows the id and the time of a date that has the series status, and says which date is next', () => {
    const [row] = collapseSeries([date(1, 'APPROVED'), date(2, 'RETURNED'), date(3, 'APPROVED')], NOW);
    expect(row).toMatchObject({ id: 'd2', status: 'RETURNED', series_total: 3 });
    expect(row.series_next).toEqual({ starts_at: '2031-03-11T01:00:00Z', ends_at: '2031-03-11T02:00:00Z' });
    expect(row.series_dates.map((d) => d.id)).toEqual(['d1', 'd2', 'd3']);
  });

  it('waiting beats returned: the row is the waiting date, not the next one', () => {
    const [row] = collapseSeries([date(1, 'RETURNED'), date(2, 'PENDING_HR'), date(3, 'RETURNED')], NOW);
    expect(row).toMatchObject({ id: 'd2', status: 'PENDING_HR' });
  });

  it('keeps the next date when it has the series status', () => {
    const [row] = collapseSeries([date(1, 'APPROVED'), date(2, 'APPROVED')], NOW);
    expect(row).toMatchObject({ id: 'd1', status: 'APPROVED' });
  });

  it('leaves out a series that this-and-following replaced in full, and keeps one that was cancelled on its own', () => {
    const replaced = [date(1, 'CANCELLED', { cancel_reason: 'Replaced when the series was changed from Mar 11, 2031' }), date(2, 'CANCELLED', { cancel_reason: 'Replaced when the series was changed from Mar 11, 2031' })];
    const own = [date(1, 'CANCELLED', { series_id: 's2', id: 'o1', cancel_reason: 'No room' }), date(2, 'CANCELLED', { series_id: 's2', id: 'o2', cancel_reason: 'No room' })];
    expect(collapseSeries([...replaced, ...own], NOW).map((r) => r.series_id)).toEqual(['s2']);
  });

  it('passes a single Activity through', () => {
    const one = { id: 'x', series_id: null, status: 'APPROVED', starts_at: '2031-03-12T01:00:00Z' };
    expect(collapseSeries([one], NOW)).toEqual([one]);
  });
});
