import { useState } from "react";
import { manilaDayOf } from "@/lib/manilaDate.js";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { isPercentInRange } from "../../../utils/commission";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";
import { formatContractDate } from "./commissionView";
import { payLine } from "./kpiView";
import { useKpiStep } from "./useKpiStep";

/** One Final Approver's percentage and reason. For the other one's own score it is decided at once. */
function ProposeForm({ data, onDone }) {
  const { alone } = data.review;
  const [percent, setPercent] = useState("");
  const [reason, setReason] = useState("");
  const ready = percent !== "" && isPercentInRange(percent) && reason.trim();
  const send = useKpiStep(
    () => kpiScoreService.proposeKeep(data.employee.id, data.cycleStart, Number(percent), reason.trim()),
    alone ? "Saved." : "Sent to the other Final Approver.",
    onDone,
  );
  return (
    <form
      aria-label="What this score pays"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) send.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
        <Input label="Percent paid" type="number" inputMode="decimal" min={0} max={100} step={0.01} value={percent} onChange={(e) => setPercent(e.target.value)} />
        <Textarea label="Reason" placeholder="They will read this" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {alone ? "Nobody decides on their own pay, so you decide this one alone." : "It counts once the other Final Approver agrees."}
        </p>
        <div className="ml-auto flex gap-2">
          {onDone && <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>}
          <Button type="submit" size="sm" disabled={!ready || send.isPending}>{alone ? "Save" : "Propose"}</Button>
        </div>
      </div>
    </form>
  );
}

/** Who said what so far, for a score in the lowest row. */
function said({ percent, proposedBy, proposedAt, agreedBy, agreedAt }) {
  const by = proposedBy?.name ?? "A Commission Final Approver";
  if (!agreedAt) return `${by} proposed ${percent}% on ${formatContractDate(manilaDayOf(proposedAt))}. The other Final Approver has to agree.`;
  const names = agreedBy ? `${by} and ${agreedBy.name} agreed on` : `${by} decided on`;
  return `${names} ${percent}% on ${formatContractDate(manilaDayOf(agreedAt))}.`;
}

/**
 * What a KPI Score pays by the KPI table (#1908). For a score in the lowest row also what the two Commission Final
 * Approvers decided, and the box to propose or agree. The database decides who gets which part; a head is not
 * sent what was written.
 */
export default function KpiReview({ data }) {
  const [changing, setChanging] = useState(false);
  const { review } = data;
  const agree = useKpiStep(() => kpiScoreService.agreeKeep(data.employee.id, data.cycleStart, review.percent), "Agreed.");
  const line = payLine(data);
  if (!line) return null;
  if (!review) return <p className="text-sm text-foreground">{line}</p>;
  // Nothing is proposed yet and it is this viewer's move, so the box is open already.
  const mustPropose = review.canPropose && review.state === "to_decide";

  return (
    <section aria-label="What this score pays" className="space-y-3 rounded-lg border border-border p-4">
      <p className="text-sm text-foreground">{line}</p>
      {/* A proposal of someone who left the list since counts for nothing. */}
      {review.percent != null && review.state !== "to_decide" && (
        <div className="text-sm">
          <p className="text-xs text-muted-foreground">{said(review)}</p>
          <p className="whitespace-pre-line break-words text-foreground">{review.reason}</p>
        </div>
      )}
      {!mustPropose && !changing && (review.canAgree || review.canPropose) && (
        <div className="flex flex-wrap justify-end gap-2">
          {review.canPropose && (
            <Button type="button" variant="outline" size="sm" onClick={() => setChanging(true)}>
              {review.canAgree ? "Propose another" : "Change"}
            </Button>
          )}
          {review.canAgree && (
            <Button type="button" size="sm" disabled={agree.isPending} onClick={() => agree.mutate()}>
              Agree to {review.percent}%
            </Button>
          )}
        </div>
      )}
      {(mustPropose || changing) && <ProposeForm data={data} onDone={mustPropose ? undefined : () => setChanging(false)} />}
    </section>
  );
}
