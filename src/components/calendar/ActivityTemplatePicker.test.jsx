import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ActivityTemplatePicker from './ActivityTemplatePicker';
import SaveAsTemplate, { SaveFiledAsTemplate } from './SaveAsTemplate';
import { activityTemplateService } from '@/services/activityTemplateService';
import { employeeService } from '@/services/employeeService';
import { meetingRequestService } from '@/services/meetingRequestService';
import { DEFAULT_ACTIVITY_SETTINGS } from '@/utils/activitySettings';

let mockUser = { id: 'me', name: 'Me', is_head: false };
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
vi.mock('@/services/activityTemplateService', () => ({ activityTemplateService: { list: vi.fn(), create: vi.fn(), update: vi.fn(), setShared: vi.fn(), remove: vi.fn() } }));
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
  activityTemplateService.list.mockResolvedValue([]);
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
    mockUser = { id: 'hr', name: 'HR', accessRights: { hr: 'full' } };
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

describe('changing a template (story 35)', () => {
  it('lets the owner rename their own template', async () => {
    activityTemplateService.list.mockResolvedValue([tpl()]);
    activityTemplateService.update.mockResolvedValue();
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE']} onApply={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Use a template/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Rename Weekly sales' }));
    const box = await screen.findByDisplayValue('Weekly sales');
    await userEvent.clear(box);
    await userEvent.type(box, 'Monday sales');
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(activityTemplateService.update).toHaveBeenCalledWith('t1', { name: 'Monday sales' }));
  });

  it('gives no rename button on a shared template to someone who is not HR', async () => {
    const shared = tpl({ id: 't2', owner_id: 'other', shared: true, name: 'All hands' });
    activityTemplateService.list.mockResolvedValue([shared]);
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE']} onApply={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Use a template/ }));
    await screen.findByText('All hands');
    expect(screen.queryByRole('button', { name: 'Rename All hands' })).not.toBeInTheDocument();
  });

  it('shows the rename button on a shared template to HR', async () => {
    mockUser = { id: 'hr', name: 'HR', accessRights: { hr: 'full' } };
    activityTemplateService.list.mockResolvedValue([tpl({ id: 't2', owner_id: 'other', shared: true, name: 'All hands' })]);
    wrap(<ActivityTemplatePicker settings={DEFAULT_ACTIVITY_SETTINGS} meetingTypes={['ONSITE']} onApply={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Use a template/ }));
    expect(await screen.findByRole('button', { name: 'Rename All hands' })).toBeInTheDocument();
  });

  it('updates a template with the form, keeping its name unless a new one is typed', async () => {
    activityTemplateService.list.mockResolvedValue([tpl()]);
    activityTemplateService.update.mockResolvedValue();
    wrap(<SaveAsTemplate draft={{ activityType: 'MEETING', purpose: 'New purpose', venueId: 'v1', meetingType: 'ONSITE', meetingLink: '', participantIds: ['a'], length: 45 }} />);
    await userEvent.click(screen.getByRole('button', { name: /Save as template/ }));
    await userEvent.click(await screen.findByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'Update: Weekly sales' }));
    await userEvent.click(screen.getByRole('button', { name: 'Update template' }));
    await waitFor(() => expect(activityTemplateService.update).toHaveBeenCalled());
    expect(activityTemplateService.update.mock.calls[0]).toEqual(['t1', { name: '', fields: expect.objectContaining({ purpose: 'New purpose', length_minutes: 45 }) }]);
    expect(activityTemplateService.create).not.toHaveBeenCalled();
  });
});

describe('Save as template on a filed Activity (#1593)', () => {
  it('is on and reachable by keyboard before anything is read, and reads the Activity when pressed', async () => {
    meetingRequestService.getRequest.mockResolvedValue({
      activity_type: 'MEETING', purpose: 'Sync', venue_id: 'v1', meeting_type: 'ONSITE', meeting_link: null, participants: [],
      days: [{ starts_at: '2031-03-10T01:00:00.000Z', ends_at: '2031-03-10T02:00:00.000Z' }], starts_at: '2031-03-10T01:00:00.000Z', ends_at: '2031-03-10T02:00:00.000Z',
    });
    wrap(<SaveFiledAsTemplate requestId="r1" activityType="MEETING" />);
    const button = screen.getByRole('button', { name: /Save as template/ });
    expect(button).toBeEnabled();
    expect(meetingRequestService.getRequest).not.toHaveBeenCalled();
    button.focus();
    expect(button).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(meetingRequestService.getRequest).toHaveBeenCalledWith('r1'));
    await userEvent.type(await screen.findByPlaceholderText(/Weekly sales meeting/), 'Sync template');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save template' })).toBeEnabled());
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
    mockUser = { id: 'hr', accessRights: { hr: 'full' } };
    wrap(<SaveAsTemplate draft={draft} />);
    await userEvent.click(screen.getByRole('button', { name: /Save as template/ }));
    expect(screen.getByText('Share with everyone')).toBeInTheDocument();
  });

  it('is off while the form cannot be saved as a template', () => {
    wrap(<SaveAsTemplate draft={null} why="Set a valid start and end time first." />);
    expect(screen.getByRole('button', { name: /Save as template/ })).toBeDisabled();
  });
});
