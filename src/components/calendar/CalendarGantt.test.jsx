import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CalendarGantt from './CalendarGantt.jsx';

const days = [{ date: new Date(2026, 11, 1), ymd: '2026-12-01', weekend: false }];

const renderGantt = () =>
  render(<CalendarGantt days={days} entries={[]} layers={{}} venues={[]} todayYmd="2026-12-01" selectedYmd="2026-12-01" onOpenEntry={() => {}} />);

const edges = (container) => [...container.querySelectorAll('[data-slot="gantt-scroll-cue"]')].map((el) => el.dataset.edge);

function scrollTo(el, scrollLeft, scrollWidth) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 500 });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  el.scrollLeft = scrollLeft;
  fireEvent.scroll(el);
}

describe('CalendarGantt scroll hint', () => {
  it('fades only the side that has more columns, and none when it fits', () => {
    const { container } = renderGantt();
    const chart = screen.getByTestId('calendar-gantt');
    scrollTo(chart, 0, 500);
    expect(edges(container)).toEqual([]);
    scrollTo(chart, 0, 900);
    expect(edges(container)).toEqual(['right']);
    scrollTo(chart, 200, 900);
    expect(edges(container)).toEqual(['left', 'right']);
    scrollTo(chart, 400, 900);
    expect(edges(container)).toEqual(['left']);
  });

  it('keeps the search placeholder short and its full name', () => {
    renderGantt();
    expect(screen.getByLabelText('Find a person or department')).toHaveAttribute('placeholder', 'Find someone');
  });
});

describe('CalendarGantt one-day bars (#1674)', () => {
  const week = [1, 2, 3].map((d) => ({ date: new Date(2027, 1, d), ymd: `2027-02-0${d}`, weekend: false }));
  const meeting = (id, from, to, details = {}) => ({
    kind: 'MEETING',
    id,
    group_id: id,
    starts_at: `${from}T01:00:00Z`,
    ends_at: `${to}T02:00:00Z`,
    all_day: false,
    manila_date: from,
    employee: { id: 'lead', name: 'Lia Lead', department: 'SALES' },
    status: 'APPROVED',
    title: `TEST bar ${id}`,
    venue: null,
    details: { activity_type: 'ADMIN_TASK', facilitator: { id: 'lead', name: 'Lia Lead' }, participants: [], ...details },
  });
  const series = { series: { freq: 'WEEKLY', interval: 1 } };

  it('puts the title before the repeat mark and leaves the mark to a screen reader on a one-day bar', () => {
    render(
      <CalendarGantt
        days={week}
        entries={[meeting('one', '2027-02-01', '2027-02-01', series)]}
        layers={{ meetings: true }}
        venues={[]}
        todayYmd="2027-02-01"
        selectedYmd="2027-02-01"
        onOpenEntry={() => {}}
      />,
    );
    const bar = screen.getAllByTestId('people-bar').find((b) => b.textContent.includes('TEST bar one'));
    const label = bar.querySelector('[data-testid="people-bar-label"]');
    const mark = bar.querySelector('[data-testid="series-mark"]');
    expect(label.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mark.getAttribute('class')).toContain('sr-only');
    expect(bar).toHaveAttribute('title', expect.stringContaining('TEST bar one'));
  });
});
