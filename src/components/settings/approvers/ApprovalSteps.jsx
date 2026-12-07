import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { approvalSettingsService } from "@/services/approvalSettingsService";
import { APPROVER_LIST_LABELS } from "@/constants/approvers";
import { approvalTypesKey } from "./approvalKeys";

const message = (error) => (error?.message || "Something went wrong.").replace(/^[a-z_ ]+: /, "");

const whoText = (step) => {
  switch (step.whoKind) {
    case "list":
      return APPROVER_LIST_LABELS[step.whoRef] ?? step.whoRef;
    case "head":
      return "The person's department head";
    case "hr":
      return "HR";
    case "record_person":
      return "The person named on the record";
    default:
      return "People with the access";
  }
};

const lockedWhy = (type, step) =>
  type.steps.length === 1
    ? "The only step of this Approval, so it cannot be turned off."
    : `${step.word} is part of the module's own rule, so it stays as it is.`;

/**
 * The steps of an Approval type that is Live (#1512): on or off, one person or two, and block or warn
 * where the type allows it. Changes apply to Approvals opened from now on; one already waiting keeps its steps.
 * A locked step says why on hover.
 */
export default function ApprovalSteps({ type }) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: approvalTypesKey });

  const setStep = useMutation({
    mutationFn: ({ step, enabled, peopleNeeded }) => approvalSettingsService.setStep(type.key, step.key, { enabled, peopleNeeded }),
    onSuccess: () => toast.success("Step saved. It applies to new Approvals."),
    onError: (error) => toast.error(message(error)),
    onSettled: refresh,
  });
  const setBlocks = useMutation({
    mutationFn: (noBlocks) => approvalSettingsService.setBlocks(type.key, noBlocks),
    onSuccess: () => toast.success("Saved. It applies to new Approvals."),
    onError: (error) => toast.error(message(error)),
    onSettled: refresh,
  });

  return (
    <div className="divide-y divide-border rounded-lg border border-border" data-testid={`approval-steps-${type.key}`}>
      {type.steps.map((step) => {
        const lock = step.locked ? lockedWhy(type, step) : undefined;
        return (
          <div key={step.key} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5" data-testid={`approval-step-${type.key}-${step.key}`}>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {step.position}. {step.word}
              </p>
              <p className="text-xs text-muted-foreground">{whoText(step)}</p>
            </div>
            <div className="flex items-center gap-4">
              <Tooltip content={lock}>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  Two people
                  <Switch
                    size="sm"
                    checked={step.peopleNeeded === 2}
                    disabled={step.locked || setStep.isPending}
                    aria-label={`${step.word}: two people`}
                    onCheckedChange={(on) => setStep.mutate({ step, enabled: step.enabled, peopleNeeded: on ? 2 : 1 })}
                  />
                </span>
              </Tooltip>
              <Tooltip content={lock}>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  On
                  <Switch
                    size="sm"
                    checked={step.enabled}
                    disabled={step.locked || setStep.isPending}
                    aria-label={`${step.word}: on`}
                    onCheckedChange={(on) => setStep.mutate({ step, enabled: on, peopleNeeded: step.peopleNeeded })}
                  />
                </span>
              </Tooltip>
            </div>
          </div>
        );
      })}
      <div className="flex items-center justify-between gap-3 px-3 py-2.5" data-testid={`approval-blocks-${type.key}`}>
        <p className="text-sm font-medium text-foreground">A no blocks the next move</p>
        <Tooltip content={type.blocksEditable ? "Off means a no only warns." : `${type.label} has its own rule for a no.`}>
          <span>
            <Switch
              size="sm"
              checked={type.noBlocks}
              disabled={!type.blocksEditable || setBlocks.isPending}
              aria-label={`${type.label}: a no blocks`}
              onCheckedChange={(on) => setBlocks.mutate(on)}
            />
          </span>
        </Tooltip>
      </div>
    </div>
  );
}
