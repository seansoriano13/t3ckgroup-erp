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
