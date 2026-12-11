import { useQuery } from "@tanstack/react-query";
import { DetailSection } from "@/components/ui/DetailParts";
import { MEETING_STATUS_LABEL, meetingRequestService } from "@/services/meetingRequestService";
import { formatDayLabel } from "@/components/calendar/activityDays.js";
import { manilaDate, manilaTime } from "@/lib/manilaDate.js";

/**
 * The dates of a repeating Activity (#1592), one line each, so HR sees every date before answering once for all
 * of them. Nothing shows for a single Activity. `requestId` is any date of the series (the anchor in the queue).
 */
export function SeriesDatesSection({ requestId }) {
  const { data: dates = [] } = useQuery({
    queryKey: ["meeting-requests", "series-dates", requestId],
    queryFn: () => meetingRequestService.seriesDates(requestId),
    enabled: Boolean(requestId),
  });
  if (dates.length < 2) return null;
  const waiting = dates.filter((d) => d.status === "PENDING_HR").length;
  return (
    <DetailSection title="Dates" aside={waiting ? `${waiting} of ${dates.length} waiting` : `${dates.length} dates`}>
      <ul className="max-h-56 divide-y divide-border/70 overflow-y-auto text-xs" data-testid="series-dates">
        {dates.map((d) => (
          <li key={d.id} className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5">
            <span className="font-semibold">{formatDayLabel(manilaDate(d.starts_at))}</span>
            <span className="text-muted-foreground">
              {manilaTime(d.starts_at)} to {manilaTime(d.ends_at)}
            </span>
            {d.venue?.name && <span className="min-w-0 truncate text-muted-foreground">{d.venue.name}</span>}
            <span className="ml-auto text-muted-foreground">{MEETING_STATUS_LABEL[d.status] ?? d.status}</span>
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}
