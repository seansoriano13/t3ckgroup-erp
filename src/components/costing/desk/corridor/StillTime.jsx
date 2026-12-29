/**
 * "Is there still time?" (#1990), inside the Bid decision card: from today to the delivery deadline, each step and
 * how long it usually takes us, and whether that fits. It informs only and never blocks a decision.
 *
 * With a live decision it opens on what that decision saw, kept that day; today's numbers are a tap away until a
 * Go locks the sheet. A step's days can be typed for this bid, with a reason, by whoever reads the card.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { cn } from "@/lib/utils";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import QueryError from "../../../ui/QueryError";
import StatusBadge from "../../../StatusBadge";
import { costingKeys } from "../../costingKeys";
import { costingMatrixService } from "../../../../services/costingMatrixService";
import { formatDate } from "../../../../utils/formatDate";
import { STILL_TIME_STEP_LABEL, STILL_TIME_VERDICT, daysText, longestStep, stepDays, stepSource, stillTimeKindNote, stillTimeSentence } from "../../../../utils/stillTime";

// One shade per step along the line, in order, so neighbours stay apart in light and dark.
const SEGMENT = ["bg-mauve-11", "bg-mauve-8", "bg-mauve-10", "bg-mauve-7", "bg-mauve-9", "bg-mauve-6"];

/** Today to the deadline, with the usual days laid along it. Past the deadline mark is time we don't have. */
function TimeLine({ estimate }) {
  const { days_left: left, usual_total: usual, deadline, steps } = estimate;
  const room = Math.max(left, 0);
  const span = Math.max(room, usual, 1);
  const width = (days) => `${(days / span) * 100}%`;
  return (
    <div className="space-y-1">
      <div className="relative h-2.5 overflow-hidden rounded-full bg-mauve-3" aria-hidden="true">
        <div className="flex h-full">
          {steps.map((step, i) => {
            const days = stepDays(step)?.usual;
            return days ? <div key={step.step} className={cn("h-full border-r border-card", SEGMENT[i % SEGMENT.length])} style={{ width: width(days) }} /> : null;
          })}
        </div>
        {usual > room && <div className="absolute inset-y-0 w-0.5 bg-red-9" style={{ left: width(room) }} />}
      </div>
      <div className="flex justify-between gap-3 text-xs text-muted-foreground">
        <span>Today</span>
        <span className="text-right">
          Deliver by {formatDate(deadline)} ({left < 0 ? `${daysText(-left)} ago` : daysText(left)})
        </span>
      </div>
    </div>
  );
}

function TypeDays({ step, busy, onSave, onCancel }) {
  const [days, setDays] = useState(step.typed ? String(step.typed.days) : "");
  const [reason, setReason] = useState(step.typed?.reason ?? "");
  const label = STILL_TIME_STEP_LABEL[step.step];
  const valid = /^\d{1,3}$/.test(days.trim()) && reason.trim() !== "";
  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave({ days: Number(days), reason: reason.trim() });
      }}
    >
      <div className="flex gap-2">
        <Input aria-label={`Days for ${label}`} inputMode="numeric" placeholder="Days" value={days} onChange={(e) => setDays(e.target.value)} containerClassName="w-20 shrink-0" autoFocus />
        <Input aria-label={`Reason for the ${label} days`} placeholder="Why this many days?" value={reason} onChange={(e) => setReason(e.target.value)} containerClassName="min-w-0 flex-1" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!valid || busy}>
          Save days
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {step.typed && (
          <Button type="button" size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => onSave({ days: null, reason: null })}>
            Use past orders
          </Button>
        )}
      </div>
    </form>
  );
}

function Steps({ estimate, canType, writes, matrixId, nameOf }) {
  const [typing, setTyping] = useState(null);
  const longest = longestStep(estimate.steps);
  const save = (step, values) =>
    writes.run(async () => {
      await costingMatrixService.typeStillTimeStep(matrixId, { step, ...values });
      setTyping(null);
    });
  return (
    <ol className="divide-y divide-border" aria-label="Steps to delivery">
      {estimate.steps.map((step) => {
        const days = stepDays(step);
        const label = STILL_TIME_STEP_LABEL[step.step];
        const by = step.typed ? nameOf(step.typed.by) : null;
        return (
          <li key={step.step} className="py-2" data-testid={`still-time-step-${step.step}`}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm font-medium">
                {label}
                {longest === step.step && <span className="ml-2 text-xs font-normal text-muted-foreground">Longest</span>}
              </span>
              <span className="shrink-0 text-right text-sm tabular-nums">
                {step.done ? "Done" : days === null ? "No number" : days.usual === days.slow ? daysText(days.usual) : `${daysText(days.usual)}, slow ${days.slow}`}
              </span>
            </div>
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 text-xs text-muted-foreground">
                {stepSource(step)}
                {step.typed && ` ${by ? `${by}: ` : ""}${step.typed.reason}`}
              </p>
              {canType && !step.done && typing !== step.step && (
                <Button type="button" variant="ghost" size="xs" className="shrink-0" aria-label={`Type the days for ${label}`} onClick={() => setTyping(step.step)}>
                  {step.typed ? "Change" : "Type days"}
                </Button>
              )}
            </div>
            {canType && typing === step.step && <TypeDays step={step} busy={writes.busy} onSave={(values) => save(step.step, values)} onCancel={() => setTyping(null)} />}
          </li>
        );
      })}
    </ol>
  );
}

export default function StillTime({ opportunityId, matrixId, decided, writes, nameOf }) {
  const [showToday, setShowToday] = useState(false);
  const { data, error, refetch } = useQuery({
    queryKey: costingKeys.stillTime(opportunityId),
    queryFn: () => costingMatrixService.stillTime(opportunityId),
  });

  if (error) {
    return (
      <div className="border-t border-border px-4 py-3">
        <QueryError error={error} onRetry={refetch} />
      </div>
    );
  }
  if (!data?.now) return null;

  const seen = decided ? data.seen : null;
  const estimate = seen && !showToday ? seen : data.now;
  const asSeen = Boolean(seen) && !showToday;
  const verdict = STILL_TIME_VERDICT[estimate.verdict];

  return (
    <section className="space-y-2 border-t border-border px-4 py-3" aria-label="Is there still time?" data-testid="still-time">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">Is there still time?</h4>
        {verdict && <StatusBadge theme={verdict.theme} label={verdict.label} />}
      </div>
      {seen && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
          <span data-testid="still-time-as-of">{asSeen ? `As it looked on ${formatDate(seen.as_of)}, when the decision was taken.` : "Today's numbers."}</span>
          {data.can_type && (
            <Button type="button" variant="ghost" size="xs" onClick={() => setShowToday((v) => !v)}>
              {asSeen ? "Show today's" : "Show what the decision saw"}
            </Button>
          )}
        </div>
      )}
      <p className="text-sm" data-testid="still-time-answer">
        {stillTimeSentence(estimate)}
      </p>
      {estimate.deadline && <TimeLine estimate={estimate} />}
      <Steps estimate={estimate} canType={data.can_type && !asSeen} writes={writes} matrixId={matrixId} nameOf={nameOf} />
      <p className="text-xs text-muted-foreground">
        Calendar days, weekends and holidays included. Usual is the middle past order; 4 in 5 were done within the slow number. {stillTimeKindNote(estimate)}
      </p>
    </section>
  );
}
