import { useQuery } from '@tanstack/react-query';
import { useMeetingRealtime } from '@/hooks/useMeetingRealtime';
import { useAuth } from '@/context/AuthContext';
import { CalendarDays } from 'lucide-react';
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
        <li key={r.id} className="break-words rounded-lg border border-border bg-card p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words font-semibold">{r.purpose}</span>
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
              <details className="mt-1">
                <summary className="cursor-pointer text-muted-foreground">Show the dates</summary>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {r.series_dates.map((d) => (
                    <li key={d.id}>
                      {formatDayLabel(manilaDate(d.starts_at))} · {manilaTime(d.starts_at)} to {manilaTime(d.ends_at)} · {MEETING_STATUS_LABEL[d.status] ?? d.status}
                    </li>
                  ))}
                </ul>
              </details>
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
