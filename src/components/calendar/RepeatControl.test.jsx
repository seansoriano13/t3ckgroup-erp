import { screen, fireEvent } from '@testing-library/react';
import { renderWithProviders as render } from '@/test/support';
import { describe, expect, it, vi } from 'vitest';
import RepeatControl from './RepeatControl.jsx';
import { meetingActions } from './meetingActions.js';
import { INITIAL_REPEAT, ruleFromRepeat, seriesDates } from '@/utils/activitySeries.js';

const LATEST = '2027-12-31';
const setup = (repeat, startDate = '2027-03-01', props = {}) => {
  const rule = ruleFromRepeat(repeat);
  const series = rule ? seriesDates({ startDate, rule, latest: LATEST }) : null;
  const onChange = vi.fn();
  render(<RepeatControl value={repeat} onChange={onChange} startDate={startDate} series={series} rule={rule} problem={null} timeText="09:00 to 10:00" latest={LATEST} {...props} />);
  return { onChange };
};

describe('RepeatControl', () => {
  it('shows only the Repeat box while nothing repeats', () => {
    setup(INITIAL_REPEAT);
    expect(screen.getByTestId('repeat-control')).toBeInTheDocument();
    expect(screen.queryByTestId('series-dates')).not.toBeInTheDocument();
    expect(screen.queryByText('Ends')).not.toBeInTheDocument();
  });

  it('lists the dates a series will create before sending, with the rule in words', () => {
    setup({ ...INITIAL_REPEAT, mode: 'DAILY', endCount: 3 });
    const list = screen.getByTestId('series-dates');
    expect(list.querySelectorAll('li')).toHaveLength(3);
    expect(list).toHaveTextContent('Mon, Mar 1');
    expect(list).toHaveTextContent('Wed, Mar 3');
    expect(screen.getByTestId('series-summary')).toHaveTextContent('Every day, 3 times · 3 dates, 1 Mar 2027 to 3 Mar 2027');
    expect(screen.getByText('Ends').parentElement).toHaveTextContent('*');
  });

  it('lets a later ticket add a control to each date', () => {
    setup({ ...INITIAL_REPEAT, mode: 'DAILY', endCount: 2 }, '2027-03-01', { renderDate: (d) => <span>extra {d.date}</span> });
    expect(screen.getByText('extra 2027-03-02')).toBeInTheDocument();
  });

  it('picks week days on a weekly rule', () => {
    const { onChange } = setup({ ...INITIAL_REPEAT, mode: 'WEEKLY', weekdays: [1], endCount: 2 });
    expect(screen.getByRole('button', { name: 'Monday' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Wednesday' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ weekdays: [1, 3] }));
  });

  it('shows what stops the series instead of the list, and says when the one-year limit cut it', () => {
    setup({ ...INITIAL_REPEAT, mode: 'DAILY', endCount: 400 }, '2027-12-30', { problem: 'This makes only one date.' });
    expect(screen.getByTestId('problem-repeat')).toHaveTextContent('only one date');
    expect(screen.queryByTestId('series-dates')).not.toBeInTheDocument();
  });

  it('says the limit when it cuts the series short', () => {
    setup({ ...INITIAL_REPEAT, mode: 'DAILY', endCount: 400 }, '2027-12-29');
    expect(screen.getByTestId('series-capped')).toHaveTextContent('one year ahead');
  });

  it('names the series\' own day when the chosen date was moved off it (#1670)', () => {
    // A monthly series on the 18th whose Feb date was moved to the 19th on its own: the list and the summary both keep the 18th.
    const repeat = { ...INITIAL_REPEAT, mode: 'MONTHLY', endCount: 4 };
    const rule = ruleFromRepeat(repeat);
    const series = seriesDates({ startDate: '2027-02-19', rule, latest: LATEST, gridFrom: '2027-03-18' });
    render(<RepeatControl value={repeat} onChange={vi.fn()} startDate="2027-02-19" gridFrom="2027-03-18" series={series} rule={rule} problem={null} timeText="09:00 to 10:00" latest={LATEST} />);
    expect(screen.getByTestId('series-dates')).toHaveTextContent('Thu, Mar 18');
    expect(screen.getByTestId('series-summary')).toHaveTextContent('Every month on the 18th, 4 times');
  });

  it('reads the day from the chosen date when there is no series rhythm', () => {
    setup({ ...INITIAL_REPEAT, mode: 'MONTHLY', endCount: 2 }, '2027-02-19');
    expect(screen.getByTestId('series-summary')).toHaveTextContent('Every month on the 19th, 2 times');
  });
});

describe('meetingActions on a date of a series', () => {
  const base = { status: 'PENDING_HR', startsAt: '2099-01-01T01:00:00.000Z', applicantId: 'ana', viewerId: 'ana', inSeries: true };
  it('allows edit and cancel at every step, since the database keeps the series whole (#1602)', () => {
    for (const status of ['PENDING_HR', 'RETURNED', 'APPROVED']) {
      expect(meetingActions({ ...base, status })).toMatchObject({ edit: true, cancel: true });
    }
    expect(meetingActions({ ...base, status: 'RETURNED' }).resend).toBe(true);
  });
  it('lets HR cancel a date that is still waiting', () => {
    expect(meetingActions({ ...base, status: 'PENDING_HR', viewerId: 'hr', isHr: true })).toMatchObject({ hrCancel: true, edit: false });
  });
});

describe('RepeatControl layout (#1679)', () => {
  it('lists the dates at full height, with no scroll area of its own inside the form', () => {
    setup({ ...INITIAL_REPEAT, mode: 'DAILY', endCount: 12 });
    const list = screen.getByTestId('series-dates');
    expect(list.querySelectorAll('li')).toHaveLength(12);
    expect(list.className).not.toMatch(/overflow-y-auto|max-h-/);
  });

  it('labels "Every" like the other fields and gives its select the number box height', () => {
    setup({ ...INITIAL_REPEAT, mode: 'CUSTOM', unit: 'day', every: '2' });
    const row = screen.getByTestId('repeat-every');
    expect(row.querySelector('label')).toHaveTextContent('Every');
    expect(screen.getByLabelText('Repeat every')).toHaveClass('h-10');
    expect(row.querySelector('[data-slot="select-trigger"]')).toHaveClass('data-[size=default]:h-10');
  });
});
