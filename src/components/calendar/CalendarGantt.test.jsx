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

  const barOf = (entry) => {
    render(
      <CalendarGantt
        days={week}
        entries={[entry].flat()}
        layers={{ meetings: true }}
        venues={[]}
        todayYmd="2027-02-01"
        selectedYmd="2027-02-01"
        onOpenEntry={() => {}}
      />,
    );
    return screen.getAllByTestId('people-bar')[0];
  };

  // Layout is not measured here: the words beside the title sit in a row that wraps out of sight, so a short bar
  // drops them whole and never the title (#1672).
  it('gives a pending bar its title first: the word "pending" wraps out of sight when there is no room', () => {
    const bar = barOf({ ...meeting('one', '2027-02-01', '2027-02-01'), status: 'PENDING' });
    const text = bar.querySelector('[data-testid="people-bar-text"]');
    const title = bar.querySelector('[data-testid="people-bar-label"]').parentElement;
    expect(text).toHaveClass('flex-wrap', 'overflow-hidden');
    expect(title).toHaveClass('min-w-0', 'max-w-full');
    expect(title).not.toHaveTextContent('pending');
    expect(text).toHaveTextContent('pending');
    expect(bar).toHaveClass('border-dashed');
    expect(bar).toHaveAttribute('title', expect.stringContaining('(pending)'));
  });

  it('never lets a long Status take more than half of a two-day bar', () => {
    const status = { activity_status: 'Waiting for the customer', days_total: 2 };
    const bar = barOf([
      { ...meeting('two', '2027-02-01', '2027-02-01', status), id: 'two-1', group_id: 'two' },
      { ...meeting('two', '2027-02-02', '2027-02-02', status), id: 'two-2', group_id: 'two' },
    ]);
    const tag = bar.querySelector('[data-testid="activity-status-tag"]');
    expect(tag).toHaveClass('max-w-[45%]');
    const title = bar.querySelector('[data-testid="people-bar-label"]').parentElement;
    expect(title).toContainElement(tag);
    expect(title).not.toHaveTextContent('2 days');
  });
});
