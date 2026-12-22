import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CalendarMonth from './CalendarMonth.jsx';

// February 2027: the 19th is a Friday, the 20th a Saturday.
const entry = (id, ymd, over = {}) => ({
  kind: 'MEETING',
  id,
  group_id: id,
  starts_at: `${ymd}T05:15:00Z`,
  ends_at: `${ymd}T06:15:00Z`,
  all_day: false,
  manila_date: ymd,
  employee: { id: 'lead', name: 'Lia Lead' },
  status: 'APPROVED',
  title: `TEST month line ${id}`,
  details: { activity_type: 'ADMIN_TASK' },
  ...over,
});

const renderMonth = (entries) =>
  render(<CalendarMonth anchor="2027-02-01" entries={entries} todayYmd="2027-02-01" onOpenEntry={() => {}} />);

const lineFor = (title) => screen.getAllByTestId('month-line').find((el) => el.textContent.includes(title));

describe('CalendarMonth entry lines (#1673)', () => {
  it('keeps the title on every line and shows the time only on a weekday from the laptop band up', () => {
    renderMonth([entry('fri', '2027-02-19'), entry('sat', '2027-02-20')]);
    const weekday = lineFor('TEST month line fri');
    const time = within(weekday).getByTestId('month-line-time');
    expect(time).toHaveClass('hidden', 'lg:inline');
    expect(within(weekday).getByText('TEST month line fri')).toBeInTheDocument();
    const weekend = lineFor('TEST month line sat');
    expect(within(weekend).queryByTestId('month-line-time')).toBeNull();
    expect(within(weekend).getByText('TEST month line sat')).toBeInTheDocument();
  });

  it('drops the time first when a line also carries a Status, so the title keeps its room', () => {
    renderMonth([entry('fri', '2027-02-19', { details: { activity_type: 'ADMIN_TASK', activity_status: 'Delivered' } })]);
    const line = lineFor('TEST month line fri');
    expect(within(line).getByTestId('activity-status-tag')).toBeInTheDocument();
    const time = within(line).getByTestId('month-line-time');
    expect(time).toHaveClass('hidden', 'lg:@min-[13rem]:inline');
    expect(time).not.toHaveClass('lg:inline');
  });

  it('clips each line to its own day', () => {
    renderMonth([entry('fri', '2027-02-19')]);
    expect(lineFor('TEST month line fri')).toHaveClass('overflow-hidden', 'min-w-0');
  });

  it('gives a pending one-day line the dashed outline of the Pending key', () => {
    renderMonth([entry('fri', '2027-02-19', { status: 'PENDING' }), entry('thu', '2027-02-18')]);
    const pending = lineFor('TEST month line fri');
    expect(pending).toHaveAttribute('data-pending', 'true');
    expect(pending).toHaveClass('border-dashed', 'border-mauve-9');
    expect(lineFor('TEST month line thu')).not.toHaveClass('border-dashed');
  });

  it('keeps the repeat mark for a screen reader when the line is narrow', () => {
    renderMonth([entry('fri', '2027-02-19', { details: { activity_type: 'ADMIN_TASK', series: { freq: 'WEEKLY', interval: 1 } } })]);
    const mark = within(lineFor('TEST month line fri')).getByTestId('series-mark');
    expect(mark.getAttribute('class')).toContain('@max-[7.5rem]:sr-only');
  });
});
