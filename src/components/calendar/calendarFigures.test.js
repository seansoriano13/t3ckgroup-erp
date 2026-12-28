import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * #1680 (spec #1672): DESIGN "Figure" keeps mono for record numbers, amounts and version badges. The Calendar's
 * times and counts are none of those, so no Calendar part uses the mono font; they keep tabular figures instead.
 */
describe('Calendar figures', () => {
  const dir = 'src/components/calendar';
  const parts = readdirSync(dir).filter((f) => f.endsWith('.jsx') && !f.includes('.test.'));

  it('uses no mono font in any Calendar part', () => {
    const mono = parts.filter((f) => readFileSync(`${dir}/${f}`, 'utf8').includes('font-mono'));
    expect(mono).toEqual([]);
  });

  it('keeps tabular figures on the times and counts that were mono', () => {
    const day = readFileSync(`${dir}/CalendarDay.jsx`, 'utf8');
    const gantt = readFileSync(`${dir}/CalendarGantt.jsx`, 'utf8');
    expect(day).toMatch(/text-\[11px\] tabular-nums/);
    expect(gantt).toMatch(/ml-auto text-sm tabular-nums/);
  });
});
