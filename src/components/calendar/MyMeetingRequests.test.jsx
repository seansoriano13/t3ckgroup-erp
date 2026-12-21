/** #1336 (spec #1331): My Activities uses the shared StatusBadge and EmptyState; the entry detail crumb is a plain word. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders as render } from '@/test/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MyMeetingRequests from './MyMeetingRequests.jsx';
import EntryDetail from './EntryDetail.jsx';
import { meetingRequestService } from '@/services/meetingRequestService';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useMeetingRealtime', () => ({ useMeetingRealtime: () => {} }));
vi.mock('./MeetingActions.jsx', () => ({ default: () => null }));

beforeEach(() => vi.restoreAllMocks());

describe('MyMeetingRequests', () => {
  it('shows a request status in StatusBadge with the same words', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([
      { id: 'm1', purpose: 'Kickoff', status: 'PENDING_HR', starts_at: '2026-10-30T01:00:00Z', ends_at: '2026-10-30T02:00:00Z', facilitator: { name: 'Dana' } },
    ]);
    render(<MyMeetingRequests />);
    const badge = await screen.findByText('Waiting for HR');
    expect(badge).toHaveClass('uppercase', 'rounded-full', 'text-label', 'border-amber-7');
  });

  it('shows the shared empty state', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([]);
    render(<MyMeetingRequests />);
    expect(await screen.findByText('No Activities yet.')).toHaveClass('font-semibold', 'text-foreground');
  });
});

describe('MyMeetingRequests rows (#1677)', () => {
  const series = {
    id: 's1',
    purpose: 'TEST a long repeating Activity title that wraps onto a second line',
    status: 'APPROVED',
    starts_at: '2027-02-19T05:15:00Z',
    ends_at: '2027-02-19T06:15:00Z',
    facilitator: { name: 'Dana' },
    series: { freq: 'WEEKLY', interval: 1 },
    series_total: 2,
    series_dates: [
      { id: 'd1', starts_at: '2027-02-19T05:15:00Z', ends_at: '2027-02-19T06:15:00Z', status: 'APPROVED' },
      { id: 'd2', starts_at: '2027-02-26T05:15:00Z', ends_at: '2027-02-26T06:15:00Z', status: 'APPROVED' },
    ],
  };

  it('keeps the badge beside the title and uses the card corner', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([series]);
    render(<MyMeetingRequests />);
    const row = await screen.findByTestId('my-activity-row');
    expect(row).toHaveClass('rounded-xl');
    const head = within(row).getByText(series.purpose).parentElement;
    expect(head).toHaveClass('items-start');
    expect(head).not.toHaveClass('flex-wrap');
  });

  it('keeps half the row for the title when a Status sits beside the badge', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([
      { ...series, series: null, series_dates: null, activity_status: 'Waiting for the customer' },
    ]);
    render(<MyMeetingRequests />);
    const pill = await screen.findByTestId('activity-status-pill');
    // Never wider than half the row; the Status goes under the badge, so the badge stays top right.
    expect(pill.parentElement).toHaveClass('max-w-1/2', 'flex-wrap-reverse', 'justify-end');
    expect(pill.parentElement).toHaveTextContent('Approved');
    expect(pill).toHaveClass('max-w-[min(12rem,100%)]');
  });

  it('opens the dates with the shared reveal, keeping its words', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([series]);
    render(<MyMeetingRequests />);
    const show = await screen.findByRole('button', { name: 'Show the dates' });
    expect(document.querySelector('details')).toBeNull();
    expect(show).toHaveAttribute('aria-expanded', 'false');
    const panel = document.getElementById(show.getAttribute('aria-controls'));
    expect(panel.closest('.reveal')).toHaveAttribute('data-open', 'false');
    await userEvent.setup().click(show);
    expect(show).toHaveAttribute('aria-expanded', 'true');
    expect(panel.closest('.reveal')).toHaveAttribute('data-open', 'true');
  });
});

describe('EntryDetail crumb', () => {
  it('shows the entry kind in the normal font', async () => {
    const entry = { kind: 'MEETING', id: 'a', title: 'Kickoff', starts_at: '2026-10-30T01:00:00Z', ends_at: '2026-10-30T02:00:00Z', manila_date: '2026-10-30', status: 'APPROVED', employee: { id: 'me', name: 'Dana' }, details: {} };
    render(<EntryDetail entry={entry} onClose={() => {}} />);
    const crumb = (await screen.findByRole('button', { name: 'Calendar' })).parentElement;
    expect(crumb).toHaveTextContent('Meeting');
    expect(crumb.querySelector('.font-mono')).toBeNull();
  });
});
