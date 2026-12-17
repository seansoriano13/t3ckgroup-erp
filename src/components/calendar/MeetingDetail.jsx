import { format } from 'date-fns';
import { parseManilaDate } from '@/lib/manilaDate.js';
import { formatEntryDate, formatEntryTime } from './entryFormat.js';
import { ExternalLink } from '@/components/ui/external-link';
import { SlideOverBody } from '@/components/ui/SlideOver';
import { DetailRow, DetailSection, PersonChip } from '@/components/ui/DetailParts';
import { ACTIVITY_TYPE_LABEL, MEETING_TYPE_LABEL, guestList, guestText, safeLink } from '@/services/meetingRequestService';
import { describeSeries } from '@/utils/activitySeries.js';
import MeetingActions from './MeetingActions.jsx';
import GroupTaskLink from './GroupTaskLink.jsx';
import { SaveFiledAsTemplate } from './SaveAsTemplate.jsx';
import { ActivityStatusField } from './ActivityStatus.jsx';
import { useAuth } from '@/context/AuthContext';
import { canSetActivityStatus, statusAllowed } from '@/utils/activityStatus';

const dayText = (ymd) => format(parseManilaDate(ymd), 'EEE, MMM d, yyyy');

/** Meeting details are visible to everyone: Venue, Lead, Participants, Guests and purpose. The stage is the panel's header badge. */
export default function MeetingDetail({ entry }) {
  const { user } = useAuth();
  const person = entry.employee ?? {};
  const d = entry.details ?? {};
  const participants = d.participants ?? [];
  const requestId = d.request_id ?? entry.group_id ?? entry.id;
  // How it went (CONTEXT.md, Status): anyone named on it, HR and Super Admins set it; nobody on a declined or cancelled one.
  const canSetStatus = canSetActivityStatus({
    user,
    stage: d.stage,
    applicantId: person.id,
    facilitatorId: d.facilitator?.id,
    participantIds: participants.map((p) => p.id),
  });
  const range = entry.span?.days > 1 ? entry.span : null;
  const guests = guestList(d.guests, d.guest_emails);
  return (
    <SlideOverBody>
      <DetailSection title="Requested by">
        <PersonChip person={{ id: person.id, name: person.name, dept: person.department, avatarPath: person.avatar }} />
      </DetailSection>
      <DetailSection title="Activity">
        <dl>
          {statusAllowed(d.stage) && (
            <DetailRow label="Status">
              <ActivityStatusField
                key={requestId}
                requestId={requestId}
                status={d.activity_status ?? null}
                note={d.activity_status_note ?? null}
                by={d.activity_status_by}
                at={d.activity_status_at}
                editable={canSetStatus}
              />
            </DetailRow>
          )}
          {d.activity_type && <DetailRow label="Activity type">{ACTIVITY_TYPE_LABEL[d.activity_type] ?? d.activity_type}</DetailRow>}
          <DetailRow label="Purpose"><span className="break-words">{d.purpose}</span></DetailRow>
          {d.meeting_type && <DetailRow label="Meeting type">{MEETING_TYPE_LABEL[d.meeting_type] ?? d.meeting_type}</DetailRow>}
          {(d.venue ?? entry.venue) && <DetailRow label="Venue">{d.venue ?? entry.venue}</DetailRow>}
          {d.meeting_link && (
            <DetailRow label="Meeting link">
              {safeLink(d.meeting_link) ? (
                <ExternalLink href={safeLink(d.meeting_link)} className="break-all underline">
                  {d.meeting_link}
                </ExternalLink>
              ) : (
                <span className="break-words">{d.meeting_link}</span>
              )}
            </DetailRow>
          )}
          {range ? (
            <>
              <DetailRow label="From">{dayText(range.first)}</DetailRow>
              <DetailRow label="To">{dayText(range.last)}</DetailRow>
            </>
          ) : (
            <>
              <DetailRow label="Date">{formatEntryDate(entry)}</DetailRow>
              {d.days_total > 1 && <DetailRow label="Day">{`Day ${d.day_index} of ${d.days_total}`}</DetailRow>}
            </>
          )}
          {!range && <DetailRow label="Time">{formatEntryTime(entry)}</DetailRow>}
          {range && (
            <DetailRow label="Days">
              <ul className="space-y-1" data-testid="activity-days">
                {range.items.map((item) => (
                  <li key={item.id} data-clicked={item.id === entry.id} className={item.id === entry.id ? 'font-semibold' : undefined}>
                    {format(parseManilaDate(item.date), 'EEE, MMM d')}: {formatEntryTime(item)}
                    {item.id === entry.id && <span className="ml-1.5 rounded-full bg-mauve-12 px-2 py-0.5 text-xs font-bold text-mauve-1">Opened</span>}
                  </li>
                ))}
              </ul>
            </DetailRow>
          )}
          {d.series && (
            <DetailRow label="Repeats">
              <span data-testid="series-rule">{describeSeries(d.series)}</span>
              {d.series.dates_total > 1 && <span className="text-muted-foreground">{` · ${d.series.dates_total} dates`}</span>}
            </DetailRow>
          )}
          <DetailRow label="Lead">{d.facilitator?.name}</DetailRow>
          <DetailRow label="Participants">{participants.length ? participants.map((p) => p.name).join(', ') : 'None'}</DetailRow>
          <DetailRow label="Guests"><span className="break-words">{guests.length ? guests.map(guestText).join(', ') : 'None'}</span></DetailRow>
        </dl>
      </DetailSection>
      {d.group_task_id && <GroupTaskLink groupTaskId={d.group_task_id} />}
    </SlideOverBody>
  );
}

/** An Activity's actions, for the detail panel's pinned footer (#1675): Save as template, then Edit, Send again and Cancel. */
export function MeetingDetailActions({ entry }) {
  const d = entry.details ?? {};
  const id = d.request_id ?? entry.group_id ?? entry.id;
  return (
    <>
      <SaveFiledAsTemplate requestId={id} activityType={d.activity_type} size="default" />
      <MeetingActions
        size="default"
        request={{ id, status: d.stage, startsAt: d.last_day_starts_at ?? entry.starts_at, applicantId: entry.employee?.id, hasVenue: Boolean(d.venue ?? entry.venue), inSeries: Boolean(d.series) }}
      />
    </>
  );
}
