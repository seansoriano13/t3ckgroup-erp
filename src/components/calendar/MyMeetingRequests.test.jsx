/** #1336 (spec #1331): My Activities uses the shared StatusBadge and EmptyState; the entry detail crumb is a plain word. */
import { screen } from '@testing-library/react';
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

describe('EntryDetail crumb', () => {
  it('shows the entry kind in the normal font', async () => {
    const entry = { kind: 'MEETING', id: 'a', title: 'Kickoff', starts_at: '2026-10-30T01:00:00Z', ends_at: '2026-10-30T02:00:00Z', manila_date: '2026-10-30', status: 'APPROVED', employee: { id: 'me', name: 'Dana' }, details: {} };
    render(<EntryDetail entry={entry} onClose={() => {}} />);
    const crumb = (await screen.findByRole('button', { name: 'Calendar' })).parentElement;
    expect(crumb).toHaveTextContent('Meeting');
    expect(crumb.querySelector('.font-mono')).toBeNull();
  });
});
