import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ActivityTemplatePicker from './ActivityTemplatePicker';
import SaveAsTemplate from './SaveAsTemplate';
import { activityTemplateService } from '@/services/activityTemplateService';
import { employeeService } from '@/services/employeeService';
import { meetingRequestService } from '@/services/meetingRequestService';
import { DEFAULT_ACTIVITY_SETTINGS } from '@/utils/activitySettings';

let mockUser = { id: 'me', name: 'Me', is_head: false };
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
vi.mock('@/services/activityTemplateService', () => ({ activityTemplateService: { list: vi.fn(), create: vi.fn(), setShared: vi.fn(), remove: vi.fn() } }));
vi.mock('@/services/employeeService', () => ({ employeeService: { getAllEmployees: vi.fn() } }));
vi.mock('@/services/meetingRequestService', async (importActual) => ({
  ...(await importActual()),
  meetingRequestService: { listVenues: vi.fn(), getRequest: vi.fn() },
}));

const tpl = (over) => ({ id: 't1', owner_id: 'me', shared: false, name: 'Weekly sales', activity_type: 'MEETING', purpose: 'Sales sync', venue_id: 'v1', meeting_type: 'ONSITE', meeting_link: null, participant_ids: ['a', 'left'], length_minutes: 60, ...over });

const wrap = (ui) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  mockUser = { id: 'me', name: 'Me', is_head: false };
  vi.clearAllMocks();
  employeeService.getAllEmployees.mockResolvedValue([{ id: 'a', name: 'Ann' }, { id: 'me', name: 'Me' }]);
  meetingRequestService.listVenues.mockResolvedValue([{ id: 'v1', name: 'Conference Room' }]);
});

describe('template picker', () => {
  it('lists my templates and the shared ones apart, and disables one the viewer cannot file with the reason', async () => {
    activityTemplateService.list.mockResolvedValue([
      tpl(),
      tpl({ id: 't2', owner_id: 'hr', shared: true, name: 'All hands', activity_type: 'EVENT' }),
    ]);
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE', 'ONLINE', 'HYBRID']} onApply={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Use a template/ }));
    expect(within(await screen.findByTestId('templates-mine')).getByText('Weekly sales')).toBeInTheDocument();
    const shared = screen.getByTestId('templates-shared');
    expect(within(shared).getByText('All hands')).toBeInTheDocument();
    expect(within(shared).getByRole('button', { name: /All hands/ })).toBeDisabled();
    expect(within(shared).getByText('Only a department head can file an Event.')).toBeInTheDocument();
    // Not mine and not HR: no remove button on the shared one.
    expect(within(shared).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });

  it('fills the form fields and says who and what was left out', async () => {
    activityTemplateService.list.mockResolvedValue([tpl({ venue_id: 'gone-venue' })]);
    const onApply = vi.fn();
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE']} onApply={onApply} />);
    await userEvent.click(await screen.findByRole('button', { name: /Use a template/ }));
    const item = await screen.findByRole('button', { name: /^Weekly sales/ });
    await waitFor(() => expect(item).toBeEnabled());
    await userEvent.click(item);
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ activityType: 'MEETING', purpose: 'Sales sync', venueId: '', participantIds: ['a'], length: 60 }));
    const notes = await screen.findByTestId('template-notes');
    expect(notes).toHaveTextContent('One Participant has left the company and was left out.');
    expect(notes).toHaveTextContent('The Venue was removed.');
  });

  it('shows nothing when there are no templates', async () => {
    activityTemplateService.list.mockResolvedValue([]);
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE']} onApply={() => {}} />);
    await waitFor(() => expect(activityTemplateService.list).toHaveBeenCalled());
    expect(screen.queryByTestId('template-picker')).not.toBeInTheDocument();
  });

  it('lets HR remove a shared template and stop sharing their own', async () => {
    mockUser = { id: 'hr', name: 'HR', is_hr: true };
    activityTemplateService.list.mockResolvedValue([tpl({ id: 't2', owner_id: 'hr', shared: true, name: 'All hands' })]);
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE']} onApply={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Use a template/ }));
    expect(await screen.findByRole('button', { name: 'Stop sharing All hands' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove All hands' }));
    activityTemplateService.remove.mockResolvedValue();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(activityTemplateService.remove).toHaveBeenCalledWith('t2'));
  });
});

describe('Save as template', () => {
  const draft = { activityType: 'MEETING', purpose: 'Sync', venueId: 'v1', meetingType: 'ONSITE', meetingLink: '', participantIds: ['a'], length: 60 };

  it('asks for a name, then keeps the Activity fields and length', async () => {
    activityTemplateService.create.mockResolvedValue({});
    wrap(<SaveAsTemplate draft={draft} />);
    await userEvent.click(screen.getByRole('button', { name: /Save as template/ }));
    const save = screen.getByRole('button', { name: 'Save template' });
    expect(save).toBeDisabled();
    expect(screen.queryByText('Share with everyone')).not.toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText(/Weekly sales meeting/), 'Monday sync');
    await userEvent.click(save);
    await waitFor(() => expect(activityTemplateService.create).toHaveBeenCalled());
    expect(activityTemplateService.create.mock.calls[0][0]).toMatchObject({
      ownerId: 'me',
      name: 'Monday sync',
      shared: false,
      fields: { activity_type: 'MEETING', purpose: 'Sync', venue_id: 'v1', meeting_type: 'ONSITE', participant_ids: ['a'], length_minutes: 60 },
    });
  });

  it('offers sharing to HR only', async () => {
    mockUser = { id: 'hr', is_hr: true };
    wrap(<SaveAsTemplate draft={draft} />);
    await userEvent.click(screen.getByRole('button', { name: /Save as template/ }));
    expect(screen.getByText('Share with everyone')).toBeInTheDocument();
  });

  it('is off while the form cannot be saved as a template', () => {
    wrap(<SaveAsTemplate draft={null} why="Set a valid start and end time first." />);
    expect(screen.getByRole('button', { name: /Save as template/ })).toBeDisabled();
  });
});
