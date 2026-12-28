import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { opportunityService } from "../../services/opportunityService";
import { formatLostReason } from "../../constants/sor";
import { formatManilaDate } from "../../lib/manilaDate";
import { formatTryAgain, tryAgainDay } from "../../utils/tryAgain";
import { pluralize } from "../../utils/plural";
import { Button } from "../ui/button";
import ConfirmDialog from "../ui/ConfirmDialog";
import ReopenButton from "./ReopenButton";
import TryAgainPicker from "./TryAgainPicker";
import { invalidateOpportunityQueries } from "./invalidateOpportunityQueries";

const Heading = ({ children }) => (
  <p className="text-label font-bold uppercase tracking-widest text-muted-foreground">{children}</p>
);

/**
 * What a Lost SOR says about trying again (#1985): why it was lost, the work
 * already done, the day it comes back, and Reopen, Remind me later or Close for
 * good. The database decides who may act. `fallback` shows until it answers, and
 * on an SOR that is not Lost.
 */
export default function LostTryAgain({ opportunity, fallback = null }) {
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState(null);
  const [day, setDay] = useState("");
  const [closing, setClosing] = useState(false);

  const { data: card = null } = useQuery({
    queryKey: ["sorTryAgain", opportunity?.id, opportunity?.flow_stage_id, opportunity?.status],
    queryFn: () => opportunityService.getTryAgainCard(opportunity.id),
    enabled: !!opportunity?.id,
  });

  const save = useMutation({
    mutationFn: (next) =>
      next ? opportunityService.setTryAgain(opportunity.id, next) : opportunityService.closeForGood(opportunity.id),
    onSuccess: (_, next) => {
      setPicking(false);
      setChoice(null);
      toast.success(next ? `We will ask again on ${formatTryAgain(next)}.` : "Closed for good.");
      invalidateOpportunityQueries(queryClient);
    },
    onError: (err) => toast.error(err.message),
  });

  if (!card) return fallback;

  const reason = formatLostReason({ lost_reason_code: card.reasonCode, lost_reason: card.note });
  const picked = tryAgainDay(choice, day);

  return (
    <section aria-label="Lost" className="space-y-3 rounded-xl border border-red-7 bg-red-9/5 px-3 py-3">
      <div>
        <Heading>Why it was lost</Heading>
        <p className="mt-1 text-sm break-words text-foreground">{reason || "No reason was recorded."}</p>
      </div>
      <div>
        <Heading>Work already done</Heading>
        {card.stages.length === 0 && card.tasksDone === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No earlier Stages or finished tasks on record.</p>
        ) : (
          <ul className="mt-1 space-y-0.5 text-sm text-foreground">
            {card.stages.map((s, i) => (
              <li key={`${s.enteredAt}-${i}`} className="flex flex-wrap justify-between gap-x-3">
                <span className="min-w-0 break-words">{s.name}</span>
                <span className="text-muted-foreground tabular-nums">{formatManilaDate(s.enteredAt)}</span>
              </li>
            ))}
            {card.tasksDone > 0 && <li>{pluralize(card.tasksDone, "finished task")}</li>}
          </ul>
        )}
      </div>
      <div>
        <Heading>Try again</Heading>
        <p className="mt-1 text-sm text-foreground">
          {card.tryAgainOn ? formatTryAgain(card.tryAgainOn) : "No day set, so nobody is reminded."}
        </p>
      </div>
      {card.canWrite &&
        (picking ? (
          <div className="space-y-2">
            <TryAgainPicker
              choice={choice}
              day={day}
              allowNone={false}
              onChange={(nextChoice, nextDay) => {
                setChoice(nextChoice);
                setDay(nextDay);
              }}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={!picked || save.isPending} onClick={() => save.mutate(picked)}>
                Save day
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <ReopenButton opportunity={opportunity} />
            <Button type="button" size="xs" variant="outline" onClick={() => setPicking(true)}>
              {card.tryAgainOn ? "Remind me later" : "Set a day"}
            </Button>
            {card.tryAgainOn && (
              <Button type="button" size="xs" variant="ghost" disabled={save.isPending} onClick={() => setClosing(true)}>
                Close for good
              </Button>
            )}
          </div>
        ))}
      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title="Close for good?"
        description="The SOR stays Lost and you will not be reminded again."
        confirmLabel="Close for good"
        onConfirm={() => save.mutate(null)}
      />
    </section>
  );
}
