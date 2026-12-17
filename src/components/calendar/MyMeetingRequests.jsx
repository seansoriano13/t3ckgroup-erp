import { useQuery } from '@tanstack/react-query';
import { useMeetingRealtime } from '@/hooks/useMeetingRealtime';
import { useAuth } from '@/context/AuthContext';
import { useId, useState } from 'react';
import { CalendarDays, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import Reveal from '@/components/record/Reveal';
import StatusBadge from '@/components/StatusBadge';
import EmptyState from '@/components/ui/EmptyState';
import PageLoading from '@/components/ui/PageLoading';
import QueryError from '@/components/ui/QueryError';
import { MEETING_STATUS_LABEL, activityWhen, lastDayStart, meetingPlace, meetingRequestService } from '@/services/meetingRequestService';
import { describeSeries } from '@/utils/activitySeries.js';
import { manilaDate, manilaTime } from '@/lib/manilaDate.js';
import { formatDayLabel } from './activityDays.js';
import MeetingActions from './MeetingActions.jsx';

// Waiting and declined statuses the shared status lookup does not know.
const BADGE_THEME = { PENDING_HEAD: 'amber', PENDING_HR: 'amber', DECLINED: 'red' };

/** "Show the dates" for a repeating Activity, opened in place with the shared Reveal. */
function SeriesDates({ dates }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="mt-1 h-auto gap-1 px-0 py-0.5 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
      >
        <ChevronRight aria-hidden className={cn('size-3.5 transition-transform duration-200', open && 'rotate-90')} />
        Show the dates
      </Button>
      <Reveal open={open} id={id}>
        <ul className="mt-1 flex flex-col gap-0.5">
          {dates.map((d) => (
            <li key={d.id}>
              {formatDayLabel(manilaDate(d.starts_at))} · {manilaTime(d.starts_at)} to {manilaTime(d.ends_at)} · {MEETING_STATUS_LABEL[d.status] ?? d.status}
            </li>
          ))}
        </ul>
      </Reveal>
    </>
  );
}

/** "My Activities": every request I filed, run as Lead, or am a Participant in, with its status and history. */
export default function MyMeetingRequests() {
  const { user } = useAuth();
  useMeetingRealtime();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['meeting-requests', 'mine', user?.id],
    queryFn: () => meetingRequestService.listMine(user.id),
    enabled: Boolean(user?.id),
  });

  if (error) return <QueryError onRetry={refetch} />;
  if (isLoading) return <PageLoading />;
  if (!data?.length) return <EmptyState icon={CalendarDays} title="No Activities yet." />;

  return (
    <ul className="flex flex-col gap-2" data-testid="my-meeting-requests">
      {data.map((r) => (
        <li key={r.id} className="break-words rounded-xl border border-border bg-card p-3 text-sm" data-testid="my-activity-row">
          {/* The badge keeps the top right; a long title wraps beside it instead of pushing it onto its own line. */}
          <div className="flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1 break-words font-semibold">{r.purpose}</span>
            <StatusBadge status={r.status} theme={BADGE_THEME[r.status]} label={MEETING_STATUS_LABEL[r.status] ?? r.status} />
          </div>
          <p className="text-xs text-muted-foreground">
            {meetingPlace(r) ? `${meetingPlace(r)} · ` : ''}{activityWhen(r)} · Lead {r.facilitator?.name}
          </p>
          {r.series_dates && (
            <div className="mt-1 text-xs" data-testid="series-line">
              <p>
                Repeats: {describeSeries(r.series)} · {r.series_total} dates · Next {activityWhen(r.series_next ?? r)}
              </p>
              <SeriesDates dates={r.series_dates} />
            </div>
          )}
          {r.return_note && r.status === 'RETURNED' && <p className="mt-1 text-xs">Returned: {r.return_note}</p>}
          {r.cancel_reason && r.status === 'CANCELLED' && <p className="mt-1 text-xs">Cancelled: {r.cancel_reason}</p>}
          <div className="mt-2">
            <MeetingActions allowHr={false} request={{ id: r.id, status: r.status, startsAt: lastDayStart(r), applicantId: r.applicant_id, hasVenue: Boolean(r.venue_id ?? r.venue), inSeries: Boolean(r.series_dates) }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
