/** #1676 (spec #1672): in the day panel the title gets the row's width, the time sits under it, and the date shows once. */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DayRail from './DayRail.jsx';

const DAY = '2027-02-19';
const activity = (id, over = {}) => ({
  kind: 'MEETING',
  id,
  group_id: id,
  starts_at: `${DAY}T05:15:00Z`,
  ends_at: `${DAY}T06:15:00Z`,
  all_day: false,
  manila_date: DAY,
  employee: { id: 'lead', name: 'Lia Lead' },
  status: 'APPROVED',
  title: `TEST rail ${id}`,
  venue: null,
  details: { activity_type: 'ADMIN_TASK' },
  ...over,
});
const layers = { meetings: true, timeOff: true, overtime: true };
const venues = [{ id: 'v1', name: 'Conference Room' }];

const renderRail = (props = {}) =>
  render(
    <DayRail
      ymd={DAY}
      entries={[activity('free'), activity('room', { venue: 'Conference Room' })]}
      layers={layers}
      venues={venues}
      todayYmd="2027-02-01"
      onOpenEntry={() => {}}
      {...props}
    />,
  );

describe('DayRail rows', () => {
  it('puts the time under the title, with no fixed time column', () => {
    renderRail({ framed: false });
    for (const row of [screen.getByTestId('rail-unplaced-row'), screen.getByTestId('rail-room-row')]) {
      const title = within(row).getByText(/^TEST rail/);
      const time = within(row).getByTestId('rail-time');
      expect(title.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(row.querySelector('.w-28')).toBeNull();
    }
    expect(within(screen.getByTestId('rail-unplaced-row')).getByText(/Admin Task/)).toBeInTheDocument();
  });
});

describe('DayRail date', () => {
  it('leaves the date to the panel title when it sits in the panel', () => {
    renderRail({ framed: false });
    expect(screen.queryByText('February 19')).toBeNull();
    expect(screen.queryByText('Friday')).toBeNull();
  });

  it('keeps the date when it stands alone, and the Today mark either way', () => {
    renderRail({ framed: true, todayYmd: DAY });
    expect(screen.getByText('February 19')).toBeInTheDocument();
    expect(screen.getByText('Today')).toBeInTheDocument();
  });
});
