import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ClipboardCheck } from "lucide-react";

import { Button } from "../ui/button";
import StatusBadge from "../StatusBadge";
import { costingEvaluationSettingsService } from "../../services/costingEvaluationSettingsService";
import { costingMatrixService } from "../../services/costingMatrixService";
import { COMPLIANCE_LABEL } from "../../constants/costing";
import { formatDate } from "../../utils/formatDate";
import { costingKeys } from "./costingKeys";

/**
 * The matrix header's Evaluation of Specification line (#271): the Technical verdict on the whole offer
 * ("Technical verdict: Deviates", or not judged yet), whether the evaluation is approved, and, for
 * someone on the evaluation list, the button that approves it. Approval is for the whole matrix,
 * once, and is refused until the Technical in-charge has given the verdict (#908). It locks nothing: a
 * change to a specification or the verdict clears it, and this line says why it went.
 *
 * Whether the viewer is on the list is read from `costing_signer_lists`, which the database shows a
 * member only their own row of (a Super Admin sees them all, so the viewer's id is matched).
 */
export default function EvaluationBar({ matrix, opportunityId, actorId, nameOf, writes }) {
  const { busy, run } = writes;
  const { evaluation } = matrix;
  const verdict = matrix.matrix?.compliance ?? null;

  const { data: signers = [] } = useQuery({
    queryKey: costingKeys.evaluationList(opportunityId),
    queryFn: () => costingEvaluationSettingsService.getSigners(),
    retry: false,
    staleTime: 60_000,
  });
  const onList = Boolean(actorId) && signers.includes(actorId);
  // The Technical in-charge gave the verdict, so someone else approves it, even if they are on the list (#911).
  const isInCharge = Boolean(actorId) && actorId === (matrix.matrix?.technical_incharge_id ?? null);
  const canApprove = onList && !isInCharge;

  const summary = verdict ? `Technical verdict: ${COMPLIANCE_LABEL[verdict]}` : "Technical verdict not given yet";
  const waiting = verdict ? 0 : 1;
  const signer = evaluation.signoff?.signed_by;
  const reason = evaluation.cleared?.cleared_reason;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border/70 bg-card/50 px-4 py-3" data-testid="evaluation-bar">
      {/* The title and verdict keep at least 16rem, so on a phone the approval badge drops under them instead of squeezing the title onto two lines. */}
      <div className="flex min-w-[min(100%,16rem)] flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <ClipboardCheck size={14} aria-hidden="true" />
          Evaluation of Specification
        </span>
        {summary && (
          <span className="text-sm text-muted-foreground" data-testid="matrix-compliance">
            {summary}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2" data-testid="evaluation-approval">
        {evaluation.approved ? (
          <>
            <StatusBadge theme="green" title="Evaluation approved">
              <CheckCircle2 size={12} className="mr-1" aria-hidden="true" />
              Evaluation approved
            </StatusBadge>
            <span className="text-xs text-muted-foreground">
              by {nameOf?.(signer) ?? "someone on the list"}, {formatDate(evaluation.signoff.signed_at)}
            </span>
          </>
        ) : (
          <>
            <StatusBadge label="Not approved" theme="mauve" title="Evaluation not approved" />
            {reason && (
              <span className="text-xs text-muted-foreground" data-testid="evaluation-cleared">
                The last approval was cleared: {reason.charAt(0).toLowerCase() + reason.slice(1)}.
              </span>
            )}
          </>
        )}
        {onList && isInCharge && !evaluation.approved && (
          <span className="text-xs text-muted-foreground" data-testid="evaluation-incharge-note">
            You are the Technical in-charge, so someone else on the list approves this one.
          </span>
        )}
        {canApprove && !evaluation.approved && (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || waiting > 0}
              onClick={() => run(() => costingMatrixService.sign(matrix.matrixId, "evaluation_approved"))}
            >
              Approve the evaluation
            </Button>
            {waiting > 0 && (
              <span className="text-xs text-muted-foreground" data-testid="evaluation-waiting">
                The Technical verdict is not given yet.
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
