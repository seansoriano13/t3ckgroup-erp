import { describe, expect, it } from 'vitest';
import { placeDay } from './calendarDay.js';

const ymd = '2031-03-10';
const at = (hhmm, day = ymd) => `${day}T${hhmm}:00+08:00`;
const entry = (id, from, to, over = {}) => ({ id, manila_date: ymd, venue: 'Room A', starts_at: at(from), ends_at: at(to), ...over });
const column = (day, room) => day.columns.find((c) => c.room === room);
const shape = (b) => [b.entry.id, b.startMin, b.endMin, b.lane, b.lanes];

describe('placeDay', () => {
  it('reads times in Manila, whatever zone the instant is written in', () => {
    const day = placeDay([entry('utc', '09:00', '10:00', { starts_at: '2031-03-10T01:00:00Z', ends_at: '2031-03-10T02:30:00Z' })], ymd, ['Room A']);
    expect(column(day, 'Room A').blocks.map(shape)).toEqual([['utc', 540, 630, 0, 1]]);
  });

  it('shows 8 AM to 7 PM, a column for each room and one for no room', () => {
    const day = placeDay([], ymd, ['Room A', 'Room B']);
    expect([day.startHour, day.endHour]).toEqual([8, 19]);
    expect(day.columns.map((c) => c.room)).toEqual(['Room A', 'Room B', null]);
  });

  it('puts overlapping entries side by side, and reuses a lane once it is free', () => {
    const day = placeDay(
      [entry('a', '09:00', '11:00'), entry('b', '09:30', '10:00'), entry('c', '10:00', '11:30'), entry('later', '13:00', '14:00'), entry('other', '09:00', '10:00', { venue: null })],
      ymd,
      ['Room A'],
    );
    expect(column(day, 'Room A').blocks.map(shape)).toEqual([
      ['a', 540, 660, 0, 2],
      ['b', 570, 600, 1, 2],
      ['c', 600, 690, 1, 2],
      ['later', 780, 840, 0, 1],
    ]);
    expect(column(day, null).blocks.map(shape)).toEqual([['other', 540, 600, 0, 1]]);
  });

  it('keeps entries that only touch in one lane', () => {
    const day = placeDay([entry('a', '09:00', '10:00'), entry('b', '10:00', '11:00')], ymd, ['Room A']);
    expect(column(day, 'Room A').blocks.map((b) => b.lanes)).toEqual([1, 1]);
  });

  it('stretches the hours for entries before 8 AM or after 7 PM', () => {
    const day = placeDay([entry('early', '05:30', '06:15'), entry('late', '20:00', '21:30')], ymd, ['Room A']);
    expect([day.startHour, day.endHour]).toEqual([5, 22]);
    expect(column(day, 'Room A').blocks).toHaveLength(2);
  });

  it('clips an entry that spans midnight to each of its two days', () => {
    const night = entry('night', '23:00', '01:00', { ends_at: at('01:00', '2031-03-11') });
    const first = column(placeDay([night], ymd, ['Room A']), 'Room A').blocks[0];
    expect([first.startMin, first.endMin, first.continuesAfter]).toEqual([1380, 1440, true]);
    const next = placeDay([night], '2031-03-11', ['Room A']);
    const second = column(next, 'Room A').blocks[0];
    expect([second.startMin, second.endMin, second.continuesBefore]).toEqual([0, 60, true]);
    expect(next.startHour).toBe(0);
  });

  it('leaves out entries of other days', () => {
    const other = entry('o', '09:00', '10:00', { manila_date: '2031-03-12', starts_at: at('09:00', '2031-03-12'), ends_at: at('10:00', '2031-03-12') });
    expect(column(placeDay([other], ymd, ['Room A']), 'Room A').blocks).toEqual([]);
  });

  it('gives a room that is no longer listed its own column', () => {
    const day = placeDay([entry('old', '09:00', '10:00', { venue: 'Old Room' })], ymd, ['Room A']);
    expect(day.columns.map((c) => [c.room, c.listed])).toEqual([['Room A', true], ['Old Room', false], [null, false]]);
  });

  it('still places an entry with a backwards, missing or bad time', () => {
    const day = placeDay(
      [entry('back', '10:00', '09:00'), entry('none', '09:00', '10:00', { starts_at: null, ends_at: null }), entry('bad', '09:00', '10:00', { starts_at: 'soon' })],
      ymd,
      ['Room A'],
    );
    expect(column(day, 'Room A').blocks.map((b) => [b.entry.id, b.startMin, b.endMin])).toEqual([
      ['none', 480, 540],
      ['bad', 480, 540],
      ['back', 600, 630],
    ]);
  });
});
