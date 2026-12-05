import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { opportunityService } from "../../services/opportunityService";
import { canRevertStage } from "../../utils/stageRevert";
import { Button } from "../ui/button";
import RevertMoveDialogHost from "./RevertMoveDialogHost";
import { useRevertStage } from "./useRevertStage";

/**
 * Issue #386 — "Revert to last stage". Shown only when a revert is both
 * allowed for the viewer and possible for the SOR; `sor_revert_stage` is the
 * real gate, this only keeps the action from being offered in vain.
 *
 * Issue #392 — whether Stage Work needs a progress choice is asked up front
 * via `sor_revert_needs_progress_choice`, the same way #390's Return prompt
 * asks `getReturnStageIds` before calling `move`: a click either opens the
 * Keep/Remove dialog or reverts straight away, never a blind attempt that
 * relies on parsing a refusal. Someone shut out of the Stage being left is
 * never asked — the pre-check itself comes back false for them.
 *
 * `onNeedsChoice` (#1476): given by a caller that shows this button in a popover. It is called
 * instead of opening the dialog here, because the dialog must outlive the popover; the caller
 * renders `RevertMoveDialogHost`.
 */
export default function RevertStageButton({ opportunity, stageName = "this Stage", onNeedsChoice }) {
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(false);

  const { data: visits = [] } = useQuery({
    queryKey: ["revertVisits", opportunity.id, opportunity.flow_stage_id],
    queryFn: () => opportunityService.getVisitsForRevert(opportunity.id),
  });

  const revert = useRevertStage(opportunity);

  if (!canRevertStage({ visits, opportunity, user })) return null;

  const handleClick = async () => {
    let needsChoice = false;
    try {
      needsChoice = await opportunityService.revertNeedsProgressChoice(opportunity.id);
    } catch {
      // sor_revert_stage itself still refuses a Revert made without a needed choice.
    }
    if (needsChoice) {
      if (onNeedsChoice) onNeedsChoice();
      else setIsOpen(true);
      return;
    }
    revert.mutate(null);
  };

  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="gap-1"
        disabled={revert.isPending}
        onClick={handleClick}
      >
        <Undo2 size={12} />
        Revert to last stage
      </Button>
      {!onNeedsChoice && (
        <RevertMoveDialogHost
          opportunity={opportunity}
          stageName={stageName}
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
        />
      )}
    </>
  );
}
