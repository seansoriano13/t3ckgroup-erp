import { format } from 'date-fns';
import { parseManilaDate } from '@/lib/manilaDate.js';
import { formatEntryDate, formatEntryTime } from './entryFormat.js';
import SlideOver, { SlideOverBody, SlideOverFooter } from '@/components/ui/SlideOver';
import StatusBadge from '@/components/StatusBadge';
import { DetailRow, DetailSection, PersonChip } from '@/components/ui/DetailParts';
import { Button } from '@/components/ui/button';
import { styleOf } from './entryKinds.jsx';
import { canWithdrawEntry } from './withdraw.js';
import { entryStatus } from './entryStatus.js';

const spanDates = (span) =>
  `${format(parseManilaDate(span.first), 'EEE, MMM d')} to ${format(parseManilaDate(span.last), 'EEE, MMM d, yyyy')}`;

/**
 * The shared body: who, when, hours, venue, and the reason only when
 * the server sent one. A multi-day request (`entry.span`, from withSpan) shows
 * its whole range, day count and total hours, not just the day clicked.
 */
export function DefaultEntryDetail({ entry }) {
  const person = entry.employee ?? {};
  const reason = entry.details?.reason;
  const many = entry.span?.days > 1;
  return (
    <SlideOverBody>
      <DetailSection title="Who">
        <PersonChip person={{ id: person.id, name: person.name, dept: person.department, avatarPath: person.avatar }} />
      </DetailSection>
      <DetailSection title="Details">
        <dl>
          {many ? (
            <>
              <DetailRow label="Dates">{spanDates(entry.span)}</DetailRow>
              <DetailRow label="Days">{entry.span.days}</DetailRow>
            </>
          ) : (
            <DetailRow label="Date">{formatEntryDate(entry)}</DetailRow>
          )}
          <DetailRow label="Time">{formatEntryTime(entry)}</DetailRow>
          {many ? (
            <DetailRow label="Total hours">{entry.span.hours}</DetailRow>
          ) : (
            entry.hours != null && <DetailRow label="Hours">{Number(entry.hours)}</DetailRow>
          )}
          {entry.venue && <DetailRow label="Venue">{entry.venue}</DetailRow>}
          {reason && <DetailRow label="Reason">{reason}</DetailRow>}
        </dl>
      </DetailSection>
    </SlideOverBody>
  );
}

function StatusBadgeOf({ entry }) {
  const status = entryStatus(entry);
  return status ? <StatusBadge status={status.status} theme={status.theme} label={status.label} /> : null;
}

/**
 * The detail panel for one Calendar entry; each kind may supply its own body (`Detail`) and its own actions
 * (`Actions`) in the registry. The status is the header's badge, and the actions sit in the pinned footer (#1675).
 */
export default function EntryDetail({ entry, onClose, entries = [], viewerId = null, onWithdraw = null }) {
  return (
    <SlideOver
      record={entry}
      icon={entry ? styleOf(entry)?.icon : undefined}
      crumb="Calendar"
      identity={(e) => ({
        ref: styleOf(e)?.label ?? e.kind,
        monoRef: false,
        title: e.span?.days > 1 && e.kind !== 'MEETING' ? `${styleOf(e)?.label} · ${e.span.days} days` : e.title || styleOf(e)?.label || e.kind,
        badge: <StatusBadgeOf entry={e} />,
        subtitle: e.employee?.name,
      })}
      onClose={onClose}
    >
      {(e) => {
        const Body = styleOf(e)?.Detail ?? DefaultEntryDetail;
        const Actions = styleOf(e)?.Actions;
        const withdraw = onWithdraw && canWithdrawEntry(e, entries, viewerId);
        return (
          <>
            <Body entry={e} />
            {(Actions || withdraw) && (
              // Hidden when none of its actions is allowed, so no empty bar is pinned to the bottom.
              <div className="not-has-[button]:hidden" data-testid="entry-detail-footer">
                <SlideOverFooter>
                  <div className="flex flex-wrap items-center gap-2">
                    {Actions && <Actions entry={e} />}
                    {withdraw && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          onWithdraw(e);
                          onClose();
                        }}
                      >
                        Withdraw
                      </Button>
                    )}
                  </div>
                </SlideOverFooter>
              </div>
            )}
          </>
        );
      }}
    </SlideOver>
  );
}
