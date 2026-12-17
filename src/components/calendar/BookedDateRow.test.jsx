import { useState } from 'react';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithProviders as render } from '@/test/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RepeatControl from './RepeatControl.jsx';
import BookedDateRow from './BookedDateRow.jsx';
import { useBookedDates } from './useBookedDates.js';
import { meetingRequestService } from '@/services/meetingRequestService';
import { INITIAL_REPEAT, ruleFromRepeat, seriesDates } from '@/utils/activitySeries.js';
import { NO_CHOICES, keptDates, pruneChoices, setDateVenue, toggleSkip } from '@/utils/bookedDates.js';

vi.mock('@/services/meetingRequestService', async (importActual) => ({
  ...(await importActual()),
  meetingRequestService: { bookedDates: vi.fn() },
}));

const VENUES = [{ id: 'v1', name: 'Conference Room' }, { id: 'v2', name: 'Admin Office' }];
const REPEAT = { ...INITIAL_REPEAT, mode: 'DAILY', endCount: 4 };
const holder = (purpose, who = 'Dana Lim') => ({ id: 'h', purpose, startsAt: '2027-03-02T01:00:00.000Z', endsAt: '2027-03-02T02:00:00.000Z', applicantName: who, venueName: 'Conference Room' });

/** The form's part of the series, wired like MeetingRequestDialog wires it. */
function Harness({ venueId = 'v1', start = '09:00', end = '10:00' }) {
  const [dateChoices, setChoices] = useState(NO_CHOICES);
  const rule = ruleFromRepeat(REPEAT);
  const series = seriesDates({ startDate: '2027-03-01', rule, latest: '2027-12-31' });
  const choices = pruneChoices(dateChoices, series.dates);
  const bookings = useBookedDates({ dates: series.dates, start, end, formVenueId: venueId, choices });
  const kept = keptDates(series.dates, choices);
  return (
    <>
      <RepeatControl
        value={REPEAT}
        onChange={() => {}}
        startDate="2027-03-01"
        series={series}
        rule={rule}
        problem={null}
        timeText={`${start} to ${end}`}
        latest="2027-12-31"
        skipped={choices.skipped}
        notice={bookings.unresolved ? `${bookings.unresolved} booked` : null}
        renderDate={venueId ? (d) => <BookedDateRow date={d.date} booked={bookings.booked} choices={choices} venues={VENUES} onSkip={(day, s) => setChoices(toggleSkip(choices, day, s))} onVenue={(day, id) => setChoices(setDateVenue(choices, day, id))} /> : undefined}
      />
      <output data-testid="kept">{kept.join(',')}</output>
      <output data-testid="venues">{JSON.stringify(choices.venues)}</output>
    </>
  );
}

const rowOf = (date) => screen.getByTestId('series-dates').querySelectorAll('li')[Number(date.slice(-2)) - 1];

beforeEach(() => {
  meetingRequestService.bookedDates.mockReset();
});

describe('booked dates of a series', () => {
  it('lists each booked date with the Activity that holds it, from one call', async () => {
    meetingRequestService.bookedDates.mockResolvedValue([{ date: '2027-03-02', venueId: 'v1', holder: holder('Sales huddle') }]);
    render(<Harness />);
    const booked = await screen.findByTestId('booked-2027-03-02');
    expect(booked).toHaveTextContent('Booked: Sales huddle (Dana Lim)');
    expect(rowOf('2027-03-02')).toContainElement(booked);
    expect(screen.queryByTestId('booked-2027-03-01')).not.toBeInTheDocument();
    expect(meetingRequestService.bookedDates).toHaveBeenCalledTimes(1);
    const { items } = meetingRequestService.bookedDates.mock.calls[0][0];
    expect(items.map((i) => i.date)).toEqual(['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04']);
    expect(screen.getByTestId('problem-booked')).toHaveTextContent('1 booked');
  });

  it('skips a date, and the date count updates', async () => {
    meetingRequestService.bookedDates.mockResolvedValue([{ date: '2027-03-02', venueId: 'v1', holder: holder('Sales huddle') }]);
    render(<Harness />);
    expect(screen.getByTestId('series-summary')).toHaveTextContent('4 dates');
    fireEvent.click(await screen.findByRole('button', { name: 'Skip this date' }));
    expect(screen.getByTestId('series-summary')).toHaveTextContent('3 dates');
    expect(screen.getByTestId('series-summary')).toHaveTextContent('(1 skipped)');
    expect(screen.getByTestId('kept')).toHaveTextContent('2027-03-01,2027-03-03,2027-03-04');
    expect(screen.queryByTestId('problem-booked')).not.toBeInTheDocument();
    // It was only skipped, so nothing is asked again.
    expect(meetingRequestService.bookedDates).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add back' }));
    expect(screen.getByTestId('series-summary')).toHaveTextContent('4 dates');
  });

  it('files one date at another Venue, and checks that Venue too', async () => {
    meetingRequestService.bookedDates.mockImplementation(async ({ items }) =>
      items.filter((i) => i.date === '2027-03-02').map((i) => ({ date: i.date, venueId: i.venueId, holder: holder(i.venueId === 'v1' ? 'Sales huddle' : 'Board meeting', 'Ben Cruz') })));
    render(<Harness />);
    await screen.findByTestId('booked-2027-03-02');

    fireEvent.click(screen.getByRole('combobox', { name: 'Another Venue for 2027-03-02' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Admin Office' }));

    // The other Venue is booked that day as well: the same line comes back, naming that Activity.
    await waitFor(() => expect(screen.getByTestId('booked-2027-03-02')).toHaveTextContent('Admin Office is booked: Board meeting (Ben Cruz)'));
    expect(screen.getByTestId('venues')).toHaveTextContent('{"2027-03-02":"v2"}');
    expect(meetingRequestService.bookedDates).toHaveBeenCalledTimes(2);
    const { items } = meetingRequestService.bookedDates.mock.calls[1][0];
    expect(items.find((i) => i.date === '2027-03-02').venueId).toBe('v2');
    expect(items.find((i) => i.date === '2027-03-03').venueId).toBe('v1');
  });

  it('shows a moved date as moved once its new Venue is free', async () => {
    meetingRequestService.bookedDates.mockImplementation(async ({ items }) =>
      items.filter((i) => i.date === '2027-03-02' && i.venueId === 'v1').map((i) => ({ date: i.date, venueId: i.venueId, holder: holder('Sales huddle') })));
    render(<Harness />);
    await screen.findByTestId('booked-2027-03-02');
    fireEvent.click(screen.getByRole('combobox', { name: 'Another Venue for 2027-03-02' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Admin Office' }));
    await waitFor(() => expect(screen.getByTestId('moved-2027-03-02')).toHaveTextContent('At Admin Office'));
    expect(screen.queryByTestId('problem-booked')).not.toBeInTheDocument();
  });

  it('asks again when the time changes', async () => {
    meetingRequestService.bookedDates.mockResolvedValue([]);
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(meetingRequestService.bookedDates).toHaveBeenCalledTimes(1));
    rerender(<Harness start="13:00" end="14:00" />);
    await waitFor(() => expect(meetingRequestService.bookedDates).toHaveBeenCalledTimes(2));
    expect(meetingRequestService.bookedDates.mock.calls[1][0].items[0].startsAt).toMatch(/T05:00:00/);
  });

  it('shows no list and asks nothing when there is no Venue', async () => {
    render(<Harness venueId="" />);
    expect(screen.getByTestId('series-dates').querySelectorAll('li')).toHaveLength(4);
    expect(screen.queryByTestId(/^booked-/)).not.toBeInTheDocument();
    await Promise.resolve();
    expect(meetingRequestService.bookedDates).not.toHaveBeenCalled();
  });
});
