import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CalendarDay from './CalendarDay.jsx';
import { DEFAULT_LAYERS, TIME_OFF_OVERTIME_LAYERS } from './entryKinds.jsx';

const ymd = '2031-03-10';
const at = (hhmm) => `${ymd}T${hhmm}:00+08:00`;
const activity = (id, over = {}) => ({
  kind: 'MEETING',
  id,
  group_id: id,
  manila_date: ymd,
  starts_at: at('09:00'),
  ends_at: at('10:00'),
  status: 'APPROVED',
  venue: null,
  title: `TEST day ${id}`,
  employee: { id: 'e1', name: 'Sample Person' },
  details: { activity_type: 'ADMIN_TASK' },
  ...over,
});
const venues = [{ id: 'v1', name: 'Conference Room' }, { id: 'v2', name: 'New Room' }];

const show = (props = {}) =>
  render(<CalendarDay ymd={ymd} entries={[]} layers={DEFAULT_LAYERS} venues={venues} onOpenEntry={() => {}} {...props} />);

describe('CalendarDay', () => {
  it('has a column for each room, and one for no room', () => {
    show({ entries: [activity('free'), activity('room', { venue: 'Conference Room' })] });
    expect(within(screen.getByRole('region', { name: 'Conference Room' })).getByText('TEST day room')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'New Room' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'No room' })).getByText('TEST day free')).toBeInTheDocument();
  });

  it('does not call a room free when a filter hides its booking', () => {
    show({ unfiltered: [activity('hidden', { venue: 'New Room' })] });
    expect(screen.getByText('Booked, hidden by your filters')).toBeInTheDocument();
    expect(screen.getByText('Free all day')).toBeInTheDocument();
  });

  it('says a day is empty, and an empty hour in a room asks for that hour', () => {
    const onPickSlot = vi.fn();
    show({ onPickSlot });
    expect(screen.getByRole('status')).toHaveTextContent('Nothing on the Calendar this day.');
    fireEvent.click(screen.getByRole('button', { name: 'Book New Room at 1 PM' }));
    expect(onPickSlot).toHaveBeenCalledWith({ venueId: 'v2', date: ymd, start: '13:00', end: '14:00' });
    expect(screen.queryByRole('button', { name: /^Book No room/ })).toBeNull();
  });

  it('marks a pending entry, and opens what is clicked', () => {
    const onOpenEntry = vi.fn();
    const pending = activity('p', { status: 'PENDING' });
    show({ entries: [pending], onOpenEntry });
    const block = screen.getByTestId('day-block');
    expect(block).toHaveAttribute('data-pending', 'true');
    fireEvent.click(block);
    expect(onOpenEntry).toHaveBeenCalledWith(pending);
  });

  it('leaves the hours out when Activities are off, and keeps overtime above', () => {
    const overtime = { ...activity('ot'), kind: 'OVERTIME' };
    show({ entries: [overtime], layers: TIME_OFF_OVERTIME_LAYERS });
    expect(screen.queryByRole('group', { name: 'Hours' })).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Overtime' })).getByText('Sample Person')).toBeInTheDocument();
  });

  it('lists the arrivals of the day above the hours, and opens one', () => {
    const onOpenEntry = vi.fn();
    const arrival = { kind: 'IPAS_ARRIVAL', id: 'ipas1', manila_date: ymd, title: 'TEST arrival' };
    show({ entries: [arrival], onOpenEntry });
    fireEvent.click(within(screen.getByRole('region', { name: 'Arrivals' })).getByRole('button', { name: /TEST arrival/ }));
    expect(onOpenEntry).toHaveBeenCalledWith(arrival);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('draws an entry with bad times instead of throwing', () => {
    show({ entries: [activity('odd', { starts_at: 'soon', ends_at: null })] });
    expect(screen.getByRole('button', { name: 'TEST day odd, Sample Person' })).toBeInTheDocument();
  });
});
