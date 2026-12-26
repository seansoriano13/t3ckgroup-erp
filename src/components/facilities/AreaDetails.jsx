import { useState } from "react";
import { Button } from "@/components/ui/button";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { formatManilaDateTime, formatManilaTime } from "@/lib/manilaDate";
import { facilityEventText } from "@/utils/facilityHistory";
import { floorLabel, weekdaysText } from "@/utils/facilityStatus";
import AreaReport, { ReportPhotos } from "./AreaReport";
import AreaSkip from "./AreaSkip";
import AreaStatus from "./AreaStatus";
import { useAreaHistory } from "./useFacilities";

function AreaHistory({ areaId }) {
  const { data: events = [], isLoading, isError, refetch } = useAreaHistory(areaId);
  if (isLoading) return <PageLoading label="history" className="py-6" />;
  if (isError) return <QueryError title="The history could not be loaded." onRetry={refetch} />;
  if (!events.length) return <p className="text-sm text-muted-foreground">No history yet.</p>;
  return (
    <ul aria-label="History" className="divide-y divide-border">
      {events.map((event) => (
        <li key={event.id} className="py-2">
          <p className="text-sm text-foreground [overflow-wrap:anywhere]">
            {event.actor?.name ?? "Someone"} {facilityEventText(event)}
          </p>
          {event.detail?.note && <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{event.detail.note}</p>}
          <ReportPhotos photos={event.detail?.photos} className="my-1" />
          <p className="text-xs text-muted-foreground">{formatManilaDateTime(event.created_at)}</p>
        </li>
      ))}
    </ul>
  );
}

/** One area: where it stands on the day, the action, and its history. The same in the panel and in the window. */
export default function AreaDetails({ area, row, report, status, past, canTick, onTick, onSkip, onUnskip }) {
  const done = row?.status === "clean";
  // One main button at a time: writing a report puts the others away.
  const [writing, setWriting] = useState(false);
  return (
    <div data-testid="area-details" className="space-y-4">
      <div className="space-y-1.5">
        <h2 className="text-lg font-bold text-foreground [overflow-wrap:anywhere]">{area.name}</h2>
        <p className="text-xs text-muted-foreground">
          {floorLabel(area.floor)} · {weekdaysText(area.weekdays)}
          {!area.active && " · Retired"}
        </p>
        <AreaStatus status={status} past={past} />
        {row && (
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {done ? "Cleaned" : "Skipped"} by {row.person?.name ?? "Someone"} at {formatManilaTime(row.done_at)}
            {row.skip_reason && `: ${row.skip_reason}`}
          </p>
        )}
      </div>
      {canTick && !report && !writing && (
        <div className="space-y-2">
          <Button
            type="button"
            variant={done ? "outline" : "primary"}
            onClick={() => onTick(area, !done)}
            className="h-12 w-full text-sm font-semibold"
          >
            {done ? "Undo clean" : "Mark clean"}
          </Button>
          {(status === "not_yet" || status === "skipped") && (
            <AreaSkip key={area.id} area={area} skipped={status === "skipped"} onSkip={onSkip} onUnskip={onUnskip} />
          )}
        </div>
      )}
      <AreaReport key={area.id} area={area} report={report} past={past} canTick={canTick} writing={writing} setWriting={setWriting} />
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground">History</h3>
        <AreaHistory areaId={area.id} />
      </div>
    </div>
  );
}
