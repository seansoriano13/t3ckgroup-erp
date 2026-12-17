/**
 * An Activity's Status (grilled 2026-12-17): how it went, in the team's own words, as a pill beside the
 * Approval's badge on My Activities and the Calendar panel. Asserts what the screen offers and hands over; the
 * rules themselves are the database's (set_activity_status, policy tier).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import toast from 'react-hot-toast';
import { renderWithProviders as render } from '@/test/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MyMeetingRequests from './MyMeetingRequests.jsx';
import EntryDetail from './EntryDetail.jsx';
import { meetingRequestService } from '@/services/meetingRequestService';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useMeetingRealtime', () => ({ useMeetingRealtime: () => {} }));
vi.mock('./MeetingActions.jsx', () => ({ default: () => null }));

const delivery = {
  id: 'm1',
  purpose: 'PMS - MERET - P02483 Scheduled delivery',
  status: 'APPROVED',
  applicant_id: 'me',
  starts_at: '2026-12-15T01:00:00Z',
  ends_at: '2026-12-15T09:00:00Z',
  facilitator: { name: 'Raquel Galacgac' },
  participants: [],
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(meetingRequestService, 'statusWords').mockResolvedValue([
    { id: 'w1', word: 'Delivered', uses: 6 },
    { id: 'w2', word: 'Done', uses: 3 },
    { id: 'w3', word: 'In transit', uses: 1 },
  ]);
  vi.spyOn(meetingRequestService, 'statusHistory').mockResolvedValue([]);
});

describe('My Activities', () => {
  it('sets a Status from the words used before, and says who is told', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([delivery]);
    const set = vi.spyOn(meetingRequestService, 'setStatus').mockResolvedValue({ changed: true, told: 2 });
    const told = vi.spyOn(toast, 'success');
    const user = userEvent.setup();
    render(<MyMeetingRequests />);

    const row = await screen.findByTestId('my-activity-row');
    await user.click(within(row).getByRole('button', { name: `Set the Status, ${delivery.purpose}` }));
    const used = await within(row).findByRole('group', { name: 'Used before' });
    expect(within(used).getAllByRole('button').map((b) => b.textContent)).toEqual(['Delivered', 'Done', 'In transit']);
    await user.click(within(used).getByRole('button', { name: 'Delivered' }));

    await waitFor(() => expect(set).toHaveBeenCalledWith('m1', 'Delivered', null));
    expect(told).toHaveBeenCalledWith('Status saved. 2 people are told.');
  });

  it('shows the Status as a pill beside the Approval badge', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([{ ...delivery, activity_status: 'Delivered', activity_status_note: 'DR 1234' }]);
    render(<MyMeetingRequests />);
    const pill = await screen.findByRole('button', { name: `Status: Delivered. Change it, ${delivery.purpose}` });
    expect(pill.parentElement).toHaveTextContent('Approved');
    expect(screen.getByText('Status note: DR 1234')).toBeInTheDocument();
  });

  it('refuses an Approval word and says to cancel instead', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([delivery]);
    const set = vi.spyOn(meetingRequestService, 'setStatus');
    const user = userEvent.setup();
    render(<MyMeetingRequests />);
    await user.click(await screen.findByRole('button', { name: `Set the Status, ${delivery.purpose}` }));
    await user.type(screen.getByRole('textbox', { name: 'Status' }), 'Cancelled{Enter}');
    expect(screen.getByText('“Cancelled” is the Activity’s approval, not a Status. If it did not happen, cancel the Activity instead.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(set).not.toHaveBeenCalled();
  });

  it('offers no Status on a cancelled Activity: it did not happen', async () => {
    vi.spyOn(meetingRequestService, 'listMine').mockResolvedValue([{ ...delivery, status: 'CANCELLED', cancel_reason: 'Supplier moved it' }]);
    render(<MyMeetingRequests />);
    await screen.findByTestId('my-activity-row');
    expect(screen.queryByRole('button', { name: /Status/ })).toBeNull();
  });
});

describe('the Calendar panel', () => {
  const entry = (details, employee = { id: 'me', name: 'Micko Templado' }) => ({
    kind: 'MEETING',
    id: 'day-1',
    title: delivery.purpose,
    starts_at: delivery.starts_at,
    ends_at: delivery.ends_at,
    manila_date: '2026-12-15',
    status: 'APPROVED',
    employee,
    details: { stage: 'APPROVED', request_id: 'm1', purpose: delivery.purpose, facilitator: { id: 'lead', name: 'Raquel Galacgac' }, participants: [], ...details },
  });

  it('shows the Status with who set it, and what it was before', async () => {
    vi.spyOn(meetingRequestService, 'statusHistory').mockResolvedValue([
      { id: 'e2', action: 'STATUS_SET', changed_fields: { activity_status: { from: 'In transit', to: 'Delivered' } }, created_at: '2026-12-15T08:00:00Z', actor: { name: 'Micko Templado' } },
      { id: 'e1', action: 'STATUS_SET', changed_fields: { activity_status: { from: null, to: 'In transit' } }, created_at: '2026-12-14T02:00:00Z', actor: { name: 'Raquel Galacgac' } },
    ]);
    render(
      <EntryDetail
        entry={entry({ activity_status: 'Delivered', activity_status_by: { id: 'me', name: 'Micko Templado' }, activity_status_at: '2026-12-15T08:00:00Z' })}
        onClose={() => {}}
      />,
    );
    const field = await screen.findByTestId('activity-status-field');
    expect(within(field).getByRole('button', { name: 'Status: Delivered. Change it' })).toBeInTheDocument();
    expect(field).toHaveTextContent('Micko Templado · Dec 15, 2026 · 4:00 PM');
    const earlier = await within(field).findByRole('list', { name: 'Earlier statuses' });
    expect(earlier).toHaveTextContent('Raquel Galacgac set “In transit” · Dec 14, 2026 · 10:00 AM');
    expect(earlier).not.toHaveTextContent('Delivered');
  });

  it('shows someone not on the Activity the Status plain, with nothing to click', async () => {
    render(<EntryDetail entry={entry({ activity_status: 'Delivered' }, { id: 'someone-else', name: 'Micko Templado' })} onClose={() => {}} />);
    const field = await screen.findByTestId('activity-status-field');
    expect(within(field).getByText('Delivered')).toBeInTheDocument();
    expect(within(field).queryByRole('button')).toBeNull();
  });
});
