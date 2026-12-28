import { describe, expect, it } from 'vitest';
import { ACTIVITY_TYPES, DEFAULT_LAYERS, ENTRY_KINDS, LAYERS, TIME_OFF_OVERTIME_LAYERS, kindOf, layerOf, styleOf, visibleEntries } from './entryKinds.jsx';

describe('entry-kind registry', () => {
  it('maps each kind to its layer', () => {
    expect(layerOf('SIL')).toBe('timeOff');
    expect(layerOf('OFFSET')).toBe('timeOff');
    expect(layerOf('UNDERTIME')).toBe('timeOff');
    expect(layerOf('LWOP')).toBe('timeOff');
    expect(layerOf('OVERTIME')).toBe('overtime');
  });

  it('only points at layers that exist, and gives every kind a label, icon and colours', () => {
    const layerKeys = LAYERS.map((l) => l.key);
    for (const def of Object.values(ENTRY_KINDS)) {
      expect(layerKeys).toContain(def.layer);
      expect(def.label).toBeTruthy();
      expect(def.icon).toBeTruthy();
      expect(def.chip).toBeTruthy();
    }
  });

  it('has the layers, Meetings, SOR dates and Due Dates included', () => {
    expect(LAYERS.map((l) => l.label)).toEqual(['Meetings', 'Time Off', 'Overtime', 'SOR dates', 'Due Dates', 'Holidays', 'Arrivals']);
  });

  it('puts a company holiday on the Holidays layer, shown in the Time Off and Overtime view too', () => {
    expect(layerOf('HOLIDAY')).toBe('holidays');
    expect(DEFAULT_LAYERS.holidays).toBe(true);
    expect(TIME_OFF_OVERTIME_LAYERS.holidays).toBe(true);
  });

  it('puts a retention release entry on the SOR dates layer, and keeps it out of the Time Off and Overtime view', () => {
    expect(layerOf('SOR_DATE')).toBe('sorDates');
    expect(DEFAULT_LAYERS.sorDates).toBe(true);
    expect(TIME_OFF_OVERTIME_LAYERS.sorDates).toBe(false);
  });

  it('does not know a kind it was not given', () => {
    expect(kindOf('MOON_LANDING')).toBeNull();
    expect(layerOf('MOON_LANDING')).toBeNull();
  });

  it('hides entries of a layer that is off and skips unknown kinds', () => {
    const entries = [{ kind: 'SIL' }, { kind: 'OVERTIME' }, { kind: 'MOON_LANDING' }];
    expect(visibleEntries(entries, DEFAULT_LAYERS).map((e) => e.kind)).toEqual(['SIL', 'OVERTIME']);
    expect(visibleEntries(entries, { ...DEFAULT_LAYERS, overtime: false }).map((e) => e.kind)).toEqual(['SIL']);
  });

  it('gives each Activity type its own colour, falling back to Meeting', () => {
    const dots = Object.values(ACTIVITY_TYPES).map((t) => t.dot);
    expect(new Set(dots).size).toBe(5);
    expect(styleOf({ kind: 'MEETING', details: { activity_type: 'EVENT' } }).label).toBe('Event');
    expect(styleOf({ kind: 'MEETING', details: {} }).dot).toBe(ACTIVITY_TYPES.MEETING.dot);
    expect(styleOf({ kind: 'SIL' }).dot).toBe(ENTRY_KINDS.SIL.dot);
  });

  it('filters Activities by type only, and none chosen shows all', () => {
    const entries = [
      { kind: 'MEETING', details: { activity_type: 'EVENT' } },
      { kind: 'MEETING', details: { activity_type: 'ADMIN_TASK' } },
      { kind: 'SIL' },
    ];
    expect(visibleEntries(entries, DEFAULT_LAYERS, ['EVENT'])).toHaveLength(2);
    expect(visibleEntries(entries, DEFAULT_LAYERS, [])).toHaveLength(3);
  });
});
