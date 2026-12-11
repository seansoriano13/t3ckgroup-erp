import { describe, it, expect } from 'vitest';
import { DEFAULT_ACTIVITY_SETTINGS } from './activitySettings';
import { applyTemplate, canChangeTemplate, endFromStart, lengthBetween, templateFields, templateProblem } from './activityTemplates';

const settings = DEFAULT_ACTIVITY_SETTINGS;
const times = [{ value: '09:00' }, { value: '09:30' }, { value: '10:00' }, { value: '10:30' }];

describe('length and end', () => {
  it('works out a length and an end from a start', () => {
    expect(lengthBetween('09:00', '10:30')).toBe(90);
    expect(lengthBetween('10:00', '09:00')).toBeNull();
    expect(endFromStart('09:00', 60, times)).toBe('10:00');
  });
  it('rounds an end the list lacks up to the next time, or down to the last', () => {
    expect(endFromStart('09:00', 45, times)).toBe('10:00');
    expect(endFromStart('10:00', 240, times)).toBe('10:30');
  });
});

describe('templateFields', () => {
  it('keeps a Venue, meeting type and link only for a Meeting', () => {
    const base = { purpose: ' Sync ', venueId: 'v1', meetingType: 'HYBRID', meetingLink: 'https://x.test', participantIds: ['a', 'a', 'b'], length: 60 };
    expect(templateFields({ ...base, activityType: 'MEETING' })).toMatchObject({ venue_id: 'v1', meeting_type: 'HYBRID', meeting_link: 'https://x.test', participant_ids: ['a', 'b'], purpose: 'Sync' });
    expect(templateFields({ ...base, activityType: 'ADMIN_TASK' })).toMatchObject({ venue_id: null, meeting_type: null, meeting_link: null });
  });
});

describe('templateProblem', () => {
  it('stops an Event for someone who is not a department head, and says why', () => {
    expect(templateProblem({ activity_type: 'EVENT' }, { id: 'u', is_head: false }, settings)).toBe('Only a department head can file an Event.');
    expect(templateProblem({ activity_type: 'EVENT' }, { id: 'u', is_head: true }, settings)).toBeNull();
    expect(templateProblem({ activity_type: 'MEETING' }, { id: 'u' }, settings)).toBeNull();
  });
});

describe('canChangeTemplate', () => {
  it('lets the owner change a private one and only HR or a Super Admin a shared one', () => {
    const user = { id: 'me' };
    expect(canChangeTemplate({ owner_id: 'me', shared: false }, user)).toBe(true);
    expect(canChangeTemplate({ owner_id: 'other', shared: false }, user)).toBe(false);
    expect(canChangeTemplate({ owner_id: 'me', shared: true }, user)).toBe(false);
    expect(canChangeTemplate({ owner_id: 'other', shared: true }, user, { isHr: true })).toBe(true);
  });
});

describe('applyTemplate', () => {
  const template = { activity_type: 'MEETING', purpose: 'Sync', venue_id: 'v1', meeting_type: 'HYBRID', meeting_link: 'https://x.test', participant_ids: ['a', 'gone'], length_minutes: 60 };
  it('fills the form', () => {
    const { fields, notes } = applyTemplate(template, { people: [{ id: 'a' }, { id: 'gone2' }], venues: [{ id: 'v1' }] });
    expect(fields).toMatchObject({ venueId: 'v1', participantIds: ['a'], length: 60, meetingType: 'HYBRID' });
    expect(notes).toEqual(['One Participant has left the company and was left out.']);
  });
  it('leaves out a removed Venue with a note', () => {
    const { fields, notes } = applyTemplate(template, { people: [{ id: 'a' }, { id: 'gone' }], venues: [] });
    expect(fields.venueId).toBe('');
    expect(notes).toEqual(['The Venue was removed. Choose another one.']);
  });
});
