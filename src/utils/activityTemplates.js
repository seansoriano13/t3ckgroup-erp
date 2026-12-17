import { ACTIVITY_TYPE, MEETING_TYPE } from '../services/meetingRequestService';
import { canFileActivityType } from './activityFiling';
import { getActivitySettings } from './activitySettings';

/**
 * Activity templates (#1593). Pure helpers, no screen and no database: what a template keeps, whether the viewer
 * can file it, what it fills into the form, and what was left out.
 */

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm ?? '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN;
};
const toText = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Minutes from a start time to an end time ("09:00", "10:30" is 90), or null when the end is not after the start. */
export function lengthBetween(start, end) {
  const n = toMinutes(end) - toMinutes(start);
  return n > 0 ? n : null;
}

/**
 * The end time for a start plus a length. `times` is the form's list of allowed times ({ value }); an end the list
 * has no room for becomes the last time on it, and the form's own time check then speaks. Null when nothing can be worked out.
 */
export function endFromStart(start, length, times) {
  const s = toMinutes(start);
  if (!Number.isFinite(s) || !(length > 0)) return null;
  const wanted = toText(Math.min(s + length, 24 * 60 - 1));
  if (!times?.length) return wanted;
  if (times.some((t) => t.value === wanted)) return wanted;
  return times.find((t) => t.value > wanted)?.value ?? times[times.length - 1].value;
}

/** What a template keeps, from the form's current fields (or a filed Activity's). Only a Meeting keeps a Venue, a meeting type and a link. */
export function templateFields({ activityType, purpose, venueId, meetingType, meetingLink, participantIds, length }) {
  const meeting = activityType === ACTIVITY_TYPE.MEETING;
  return {
    activity_type: activityType,
    purpose: String(purpose ?? '').trim(),
    venue_id: meeting && venueId ? venueId : null,
    meeting_type: meeting ? meetingType || null : null,
    meeting_link: meeting && meetingLink ? String(meetingLink).trim() || null : null,
    participant_ids: [...new Set(participantIds ?? [])],
    length_minutes: length,
  };
}

/** Why the viewer cannot file this template, in a plain sentence, or null when they can. */
export function templateProblem(template, user, settings = getActivitySettings()) {
  const rule = settings.types?.[template.activity_type];
  const name = rule?.name ?? template.activity_type;
  if (!rule?.active) return `${name} is turned off.`;
  if (!canFileActivityType(user, template.activity_type, settings)) {
    return rule.whoFiles === 'HEADS' ? `Only a department head can file ${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}.` : `You cannot file ${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}.`;
  }
  return null;
}

/** Whether the viewer may change, share or remove this template: the owner for a private one, HR or a Super Admin for a shared one. */
export function canChangeTemplate(template, user, { isHr = false, isSuperAdmin = false } = {}) {
  return template.shared ? isHr || isSuperAdmin : template.owner_id === user?.id;
}

/**
 * The form fields a template fills, with the people who have left and the Venues that were removed left out.
 * `people` is the active staff, `venues` the Venues open for booking, `meetingTypes` the meeting types now switched on.
 * Returns { fields, notes }; each note is one plain sentence for the person.
 */
export function applyTemplate(template, { people = [], venues = [], meetingTypes = null } = {}) {
  const notes = [];
  const active = new Set(people.map((p) => p.id));
  const participantIds = (template.participant_ids ?? []).filter((id) => active.has(id));
  const gone = (template.participant_ids ?? []).length - participantIds.length;
  if (gone > 0) notes.push(gone === 1 ? 'One Participant has left the company and was left out.' : `${gone} Participants have left the company and were left out.`);

  let venueId = '';
  if (template.venue_id) {
    if (venues.some((v) => v.id === template.venue_id)) venueId = template.venue_id;
    else notes.push('The Venue was removed. Choose another one.');
  } else if (template.activity_type === ACTIVITY_TYPE.MEETING && template.meeting_type && template.meeting_type !== MEETING_TYPE.ONLINE) {
    // Saved with a Venue that has since been deleted outright.
    notes.push('The Venue was removed. Choose another one.');
  }

  let meetingType = template.meeting_type ?? null;
  if (meetingType && meetingTypes && !meetingTypes.includes(meetingType)) {
    notes.push('That meeting type is turned off now. Choose another one.');
    meetingType = null;
  }

  return {
    fields: {
      activityType: template.activity_type,
      purpose: template.purpose ?? '',
      venueId,
      meetingType,
      meetingLink: template.meeting_link ?? '',
      participantIds,
      length: template.length_minutes,
    },
    notes,
  };
}
