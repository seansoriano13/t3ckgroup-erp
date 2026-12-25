import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { APPROVE_CLASS } from "@/components/ui/approveClass";
import { formatManilaTime } from "@/lib/manilaDate";
import { cn } from "@/lib/utils";
import { ReportLines, ReportPhotos } from "./AreaReport";
import AreaStatus from "./AreaStatus";

/** One area: tap the row for its history; Facilities staff tick on the right, where the thumb is. */
export default function AreaRow({ area, row, report, status, past, canTick, selected, onOpen, onTick }) {
  // An open report beats the day's tick.
  const done = row?.status === "clean" && !report;
  return (
    <li className={cn("flex min-h-14 flex-wrap items-center gap-x-2", selected && "bg-muted/60")}>
      <Button
        type="button"
        variant="ghost"
        aria-current={selected || undefined}
        onClick={() => onOpen(area.id)}
        className="h-auto min-h-14 min-w-0 flex-1 flex-col items-start justify-center gap-1 self-stretch whitespace-normal rounded-none px-3 py-2 text-left"
      >
        <span className="w-full text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{area.name}</span>
        <span className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
          <AreaStatus status={status} past={past} />
          {row && !report && (
            <span className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
              {row.person?.name ?? "Someone"} · {formatManilaTime(row.done_at)}
            </span>
          )}
        </span>
        {row?.skip_reason && !report && (
          <span className="w-full text-xs font-normal text-foreground [overflow-wrap:anywhere]">{row.skip_reason}</span>
        )}
        {report && <ReportLines report={report} inRow />}
      </Button>
      {canTick && (
        <Button
          type="button"
          variant="outline"
          aria-label={done ? `Undo clean for ${area.name}` : `Mark ${area.name} clean`}
          onClick={() => onTick(area, !done)}
          className={cn(
            "mr-2 size-12 shrink-0 rounded-full p-0",
            done ? cn(APPROVE_CLASS, "border-transparent hover:text-green-1") : "border-mauve-7 text-mauve-8",
          )}
        >
          <Check className="size-6" />
        </Button>
      )}
      {report && <ReportPhotos photos={report.people.flatMap((p) => p.photos)} className="w-full px-3 pb-2" />}
    </li>
  );
}
