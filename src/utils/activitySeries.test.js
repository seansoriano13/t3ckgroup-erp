import { describe, it, expect } from 'vitest';
import { INITIAL_REPEAT, MAX_SERIES_DATES, describeRule, describeSeries, isoWeekday, ruleFromRepeat, ruleParams, repeatFromSeries, ruleProblem, seriesDates } from './activitySeries.js';

const LATEST = '2027-12-31';
const dates = (startDate, rule, latest = LATEST) => seriesDates({ startDate, rule, latest }).dates;

describe('seriesDates', () => {
  it('repeats every day and every few days, counting the first date', () => {
    expect(dates('2027-03-01', { unit: 'day', every: 1, ends: { kind: 'after', count: 4 } })).toEqual(['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04']);
    expect(dates('2027-03-01', { unit: 'day', every: 3, ends: { kind: 'after', count: 3 } })).toEqual(['2027-03-01', '2027-03-04', '2027-03-07']);
  });

  it('ends on a date, and that date itself is included', () => {
    expect(dates('2027-03-01', { unit: 'day', every: 2, ends: { kind: 'on', date: '2027-03-07' } })).toEqual(['2027-03-01', '2027-03-03', '2027-03-05', '2027-03-07']);
  });

  it('repeats weekly on the chosen week days, first date included only when it is one of them', () => {
    // 2027-03-01 is a Monday
    expect(isoWeekday('2027-03-01')).toBe(1);
    expect(dates('2027-03-01', { unit: 'week', every: 1, weekdays: [1, 3], ends: { kind: 'after', count: 5 } })).toEqual([
      '2027-03-01', '2027-03-03', '2027-03-08', '2027-03-10', '2027-03-15',
    ]);
    // Starting on a Tuesday, Monday and Wednesday: the Monday of that week is behind us, so the first date is the Wednesday.
    expect(dates('2027-03-02', { unit: 'week', every: 1, weekdays: [1, 3], ends: { kind: 'after', count: 3 } })).toEqual(['2027-03-03', '2027-03-08', '2027-03-10']);
  });

  it('repeats every other week', () => {
    expect(dates('2027-03-01', { unit: 'week', every: 2, weekdays: [5], ends: { kind: 'after', count: 3 } })).toEqual(['2027-03-05', '2027-03-19', '2027-04-02']);
  });

  it('puts a Sunday last in its week (Monday is the first day)', () => {
    expect(dates('2027-03-01', { unit: 'week', every: 1, weekdays: [7, 1], ends: { kind: 'after', count: 4 } })).toEqual(['2027-03-01', '2027-03-07', '2027-03-08', '2027-03-14']);
  });

  it('repeats monthly on the same day number', () => {
    expect(dates('2027-01-15', { unit: 'month', every: 1, ends: { kind: 'after', count: 3 } })).toEqual(['2027-01-15', '2027-02-15', '2027-03-15']);
    expect(dates('2027-01-15', { unit: 'month', every: 3, ends: { kind: 'after', count: 3 } })).toEqual(['2027-01-15', '2027-04-15', '2027-07-15']);
  });

  it('skips a month that has no such day instead of moving the date', () => {
    expect(dates('2027-01-31', { unit: 'month', every: 1, ends: { kind: 'after', count: 4 } })).toEqual(['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']);
    // 2028 is a leap year, 2027 is not
    expect(dates('2027-01-29', { unit: 'month', every: 1, ends: { kind: 'on', date: '2027-04-01' } })).toEqual(['2027-01-29', '2027-03-29']);
    expect(dates('2027-12-30', { unit: 'month', every: 2, ends: { kind: 'after', count: 2 } }, '2028-12-31')).toEqual(['2027-12-30', '2028-04-30']);
  });

  it('never goes past the one-year limit, and says so', () => {
    const rule = { unit: 'day', every: 1, ends: { kind: 'after', count: 50 } };
    const result = seriesDates({ startDate: '2027-03-01', rule, latest: '2027-03-10' });
    expect(result.dates).toHaveLength(10);
    expect(result.dates.at(-1)).toBe('2027-03-10');
    expect(result.capped).toBe(true);
    expect(seriesDates({ startDate: '2027-03-01', rule: { unit: 'day', every: 1, ends: { kind: 'on', date: '2027-03-05' } }, latest: '2027-03-10' }).capped).toBe(false);
    // A date end beyond the limit is cut at the limit.
    expect(seriesDates({ startDate: '2027-03-01', rule: { unit: 'week', every: 1, weekdays: [1], ends: { kind: 'on', date: '2029-01-01' } }, latest: '2027-03-31' }).capped).toBe(true);
  });

  it('crosses a year end without drifting by a day', () => {
    expect(dates('2027-12-30', { unit: 'day', every: 1, ends: { kind: 'after', count: 4 } }, '2028-12-31')).toEqual(['2027-12-30', '2027-12-31', '2028-01-01', '2028-01-02']);
  });

  it('caps a count at the most a series can hold', () => {
    expect(dates('2027-01-01', { unit: 'day', every: 1, ends: { kind: 'after', count: 5000 } }, '2030-12-31')).toHaveLength(MAX_SERIES_DATES);
  });

  it('makes nothing from an unfinished or impossible rule', () => {
    expect(dates('2027-03-01', null)).toEqual([]);
    expect(dates('', { unit: 'day', every: 1, ends: { kind: 'after', count: 3 } })).toEqual([]);
    expect(dates('2027-03-01', { unit: 'day', every: 1, ends: { kind: 'on', date: '' } })).toEqual([]);
    expect(dates('2027-03-01', { unit: 'day', every: 1, ends: { kind: 'on', date: '2027-02-01' } })).toEqual([]);
    expect(dates('2027-03-01', { unit: 'year', every: 1, ends: { kind: 'after', count: 3 } })).toEqual([]);
  });
});

describe('seriesDates from the series\' own rhythm (#1663)', () => {
  const grid = (startDate, rule, gridFrom) => seriesDates({ startDate, rule, latest: LATEST, gridFrom }).dates;
  const until = (date) => ({ kind: 'on', date });
  it('keeps a monthly series on its day when the chosen date was moved to another day', () => {
    // Every 15th; 15 Mar was moved to the 16th on its own.
    expect(grid('2027-03-16', { unit: 'month', every: 1, ends: until('2027-06-15') }, '2027-04-15')).toEqual(['2027-03-16', '2027-04-15', '2027-05-15', '2027-06-15']);
  });
  it('keeps a weekly series on its week day', () => {
    // Every Tuesday; 2 Mar was moved to Wednesday the 3rd.
    expect(grid('2027-03-03', { unit: 'week', every: 1, weekdays: [], ends: until('2027-03-23') }, '2027-03-09')).toEqual(['2027-03-03', '2027-03-09', '2027-03-16', '2027-03-23']);
  });
  it('keeps the spacing of a series every few days or weeks', () => {
    // Every 3 days from 1 Mar; 4 Mar was moved to the 5th.
    expect(grid('2027-03-05', { unit: 'day', every: 3, ends: until('2027-03-13') }, '2027-03-07')).toEqual(['2027-03-05', '2027-03-07', '2027-03-10', '2027-03-13']);
    // Every 2 weeks on Monday; 15 Mar was moved to Tuesday the 16th.
    expect(grid('2027-03-16', { unit: 'week', every: 2, weekdays: [1], ends: until('2027-04-26') }, '2027-03-29')).toEqual(['2027-03-16', '2027-03-29', '2027-04-12', '2027-04-26']);
  });
  it('gives the usual dates when the chosen date is on the rhythm', () => {
    const rule = { unit: 'month', every: 1, ends: until('2027-05-15') };
    expect(grid('2027-03-15', rule, '2027-04-15')).toEqual(dates('2027-03-15', rule));
  });
  it('counts the chosen date toward an "after" end', () => {
    expect(grid('2027-03-16', { unit: 'month', every: 1, ends: { kind: 'after', count: 2 } }, '2027-04-15')).toEqual(['2027-03-16', '2027-04-15']);
  });
});

describe('describeRule', () => {
  it('says each rule in words', () => {
    expect(describeRule({ unit: 'day', every: 1, ends: { kind: 'after', count: 1 } }, '2027-03-01')).toBe('Every day, 1 time');
    expect(describeRule({ unit: 'day', every: 3, ends: { kind: 'on', date: '2027-03-30' } }, '2027-03-01')).toBe('Every 3 days until 30 Mar 2027');
    expect(describeRule({ unit: 'week', every: 1, weekdays: [1], ends: { kind: 'on', date: '2027-03-30' } }, '2027-03-01')).toBe('Every Monday until 30 Mar 2027');
    expect(describeRule({ unit: 'week', every: 1, weekdays: [1, 3, 5], ends: { kind: 'after', count: 8 } }, '2027-03-01')).toBe('Every Monday, Wednesday and Friday, 8 times');
    expect(describeRule({ unit: 'week', every: 2, weekdays: [5], ends: { kind: 'after', count: 4 } }, '2027-03-01')).toBe('Every 2 weeks on Friday, 4 times');
    expect(describeRule({ unit: 'month', every: 1, ends: { kind: 'after', count: 6 } }, '2027-03-02')).toBe('Every month on the 2nd, 6 times');
    expect(describeRule({ unit: 'month', every: 3, ends: { kind: 'after', count: 4 } }, '2027-03-13')).toBe('Every 3 months on the 13th, 4 times');
    expect(describeRule({ unit: 'month', every: 1, ends: { kind: 'after', count: 4 } }, '2027-03-21')).toBe('Every month on the 21st, 4 times');
    expect(describeRule(null)).toBe('');
  });

  it('reads a saved series row', () => {
    expect(
      describeSeries({ unit: 'week', every: 1, weekdays: [2, 4], starts_on: '2027-03-02', ends_on: '2027-04-01', ends_after: null }),
    ).toBe('Every Tuesday and Thursday until 1 Apr 2027');
    expect(describeSeries({ unit: 'day', every_n: 2, weekdays: [], starts_on: '2027-03-02', ends_on: null, ends_after: 5 })).toBe('Every 2 days, 5 times');
    expect(describeSeries(null)).toBe('');
  });
});

describe('ruleParams and ruleProblem', () => {
  it('sends the rule the way the database takes it', () => {
    expect(ruleParams({ unit: 'week', every: 2, weekdays: [1, 3], ends: { kind: 'on', date: '2027-05-01' } })).toEqual({
      p_unit: 'week', p_every: 2, p_weekdays: [1, 3], p_ends_on: '2027-05-01', p_ends_after: null,
    });
    expect(ruleParams({ unit: 'day', every: 1, weekdays: [1], ends: { kind: 'after', count: '6' } })).toEqual({
      p_unit: 'day', p_every: 1, p_weekdays: [], p_ends_on: null, p_ends_after: 6,
    });
  });

  it('names what stops a series', () => {
    const rule = (over) => ({ unit: 'day', every: 1, weekdays: [], ends: { kind: 'after', count: 3 }, ...over });
    const ok = ['2027-03-01', '2027-03-02', '2027-03-03'];
    expect(ruleProblem(rule(), { dates: ok, startDate: '2027-03-01' })).toBeNull();
    expect(ruleProblem(null, { dates: [], startDate: '2027-03-01' })).toBeNull();
    expect(ruleProblem(rule({ ends: { kind: 'on', date: '' } }), { dates: [], startDate: '2027-03-01' })).toMatch(/ends on/);
    expect(ruleProblem(rule({ ends: { kind: 'on', date: '2027-02-01' } }), { dates: [], startDate: '2027-03-01' })).toMatch(/before it starts/);
    expect(ruleProblem(rule({ ends: { kind: 'after', count: '' } }), { dates: [], startDate: '2027-03-01' })).toMatch(/how many times/);
    expect(ruleProblem(rule({ unit: 'week', weekdays: [] }), { dates: ok, startDate: '2027-03-01' })).toMatch(/week day/);
    expect(ruleProblem(rule({ ends: { kind: 'after', count: 1 } }), { dates: ['2027-03-01'], startDate: '2027-03-01' })).toMatch(/only one date/);
  });
});

describe('ruleFromRepeat', () => {
  it('turns the Repeat control into a rule, or null while nothing repeats', () => {
    expect(ruleFromRepeat(INITIAL_REPEAT)).toBeNull();
    expect(ruleFromRepeat({ ...INITIAL_REPEAT, mode: 'DAILY' })).toEqual({ unit: 'day', every: 1, weekdays: [], ends: { kind: 'after', count: 8 } });
    expect(ruleFromRepeat({ ...INITIAL_REPEAT, mode: 'WEEKLY', weekdays: [2, 4], endKind: 'on', endDate: '2027-06-01' })).toEqual({
      unit: 'week', every: 1, weekdays: [2, 4], ends: { kind: 'on', date: '2027-06-01' },
    });
    expect(ruleFromRepeat({ ...INITIAL_REPEAT, mode: 'MONTHLY', weekdays: [3] })).toEqual({ unit: 'month', every: 1, weekdays: [], ends: { kind: 'after', count: 8 } });
    expect(ruleFromRepeat({ ...INITIAL_REPEAT, mode: 'CUSTOM', every: '3', unit: 'month' })).toMatchObject({ unit: 'month', every: 3 });
    expect(ruleProblem(ruleFromRepeat({ ...INITIAL_REPEAT, mode: 'CUSTOM', every: '0' }), { dates: ['2027-03-01', '2027-03-02'], startDate: '2027-03-01' })).toMatch(/1 to 99/);
  });
});

describe('repeatFromSeries (#1602)', () => {
  it('turns a saved rule back into the form, ending on the last date', () => {
    expect(repeatFromSeries({ unit: 'day', every_n: 1 }, '2027-04-30')).toMatchObject({ mode: 'DAILY', endKind: 'on', endDate: '2027-04-30' });
    expect(repeatFromSeries({ unit: 'week', every_n: 1, weekdays: [3, 1] }, '2027-04-30')).toMatchObject({ mode: 'WEEKLY', weekdays: [1, 3] });
    expect(repeatFromSeries({ unit: 'month', every_n: 1 }, '2027-04-30').mode).toBe('MONTHLY');
    expect(repeatFromSeries({ unit: 'week', every_n: 2, weekdays: [5] }, '2027-04-30')).toMatchObject({ mode: 'CUSTOM', every: 2, unit: 'week', weekdays: [5] });
  });
  it('gives the same rule back through ruleFromRepeat', () => {
    const rule = ruleFromRepeat(repeatFromSeries({ unit: 'week', every_n: 1, weekdays: [1, 3], ends_after: 5 }, '2027-04-30'));
    expect(rule).toEqual({ unit: 'week', every: 1, weekdays: [1, 3], ends: { kind: 'on', date: '2027-04-30' } });
  });
});
