import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { cn } from "@/lib/utils";
import { commissionService } from "../../../services/commissionService";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { NEVER_RELEASED, RELEASE_CONDITIONS, formatContractDate, formatDay as day, missingLabel } from "./commissionView";
import { refreshCommission } from "./refreshCommission";

/** One Release Condition: where it stands, its tick or undo for those who may, and past undos. */
function Condition({ opportunityId, condition }) {
  const queryClient = useQueryClient();
  const [collectedOn, setCollectedOn] = useState("");
  const [undoing, setUndoing] = useState(false);
  const [reason, setReason] = useState("");
  const { label, who } = RELEASE_CONDITIONS[condition.key];
  const isCollection = condition.key === "full_collection";
  const isApproval = condition.key === "management_approval";

  const change = useMutation({
    mutationFn: (run) => run(),
    onSuccess: () => {
      setUndoing(false);
      setReason("");
      setCollectedOn("");
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "conditions"),
  });

  return (
    <li aria-label={label} className="space-y-1.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">
            {label} <span className="text-xs font-normal text-muted-foreground">· {who}</span>
          </p>
          {condition.done && (
            <p className="text-xs text-muted-foreground">
              {condition.by?.name} · {day(condition.at)}
              {condition.collectedOn && ` · paid ${formatContractDate(condition.collectedOn)}`}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <StatusBadge
            theme={condition.done ? "green" : "amber"}
            label={condition.done ? "Done" : "Waiting"}
            title={isApproval ? "Given by approving this SOR's line in a Commission Release" : undefined}
          />
          {condition.canTick && !condition.done && (
            <>
              {isCollection && (
                <Input
                  type="date"
                  aria-label="Date the client finished paying"
                  value={collectedOn}
                  onChange={(e) => setCollectedOn(e.target.value)}
                  containerClassName="w-40"
                />
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Tick ${label}`}
                disabled={change.isPending || (isCollection && !collectedOn)}
                onClick={() => change.mutate(() => commissionService.tickReleaseCondition(opportunityId, condition.key, isCollection ? collectedOn : null))}
              >
                Tick
              </Button>
            </>
          )}
          {condition.canTick && condition.done && !undoing && (
            <Button type="button" variant="ghost" size="sm" aria-label={`Undo ${label}`} onClick={() => setUndoing(true)}>
              Undo
            </Button>
          )}
        </div>
      </div>

      {undoing && condition.done && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Input
            aria-label={`Reason for undoing ${label}`}
            placeholder="Why is this being undone?"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            containerClassName="min-w-[12rem] flex-1"
          />
          <Button type="button" variant="ghost" size="sm" onClick={() => setUndoing(false)}>Cancel</Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={change.isPending || !reason.trim()}
            onClick={() => change.mutate(() => commissionService.undoReleaseCondition(opportunityId, condition.key, reason))}
          >
            Undo tick
          </Button>
          <p className="w-full text-right text-xs text-muted-foreground">Everyone who can open this SOR can read it.</p>
        </div>
      )}

      {condition.history?.map((h) => (
        <p key={h.undoneAt} className="text-xs text-muted-foreground">
          {isApproval ? "Approved" : "Ticked"} by {h.by?.name} on {day(h.at)}, {isApproval ? "cleared" : "undone"} by {h.undoneBy?.name ?? "the system"} on {day(h.undoneAt)}{h.reason && `: ${h.reason}`}
        </p>
      ))}
    </li>
  );
}

/** The five Release Conditions as the database sent them, each with its tick for those who may. No amounts. */
export function ReleaseConditionList({ opportunityId, data, className, children }) {
  return (
    <section aria-label="Release Conditions" className={cn("space-y-1", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-foreground">Release Conditions</h4>
        {data.ready && <StatusBadge theme="green" label="Ready" title="The four ticks are done, with a Contract Date and a contract value" />}
      </div>
      {children}
      <ul className="divide-y divide-border/60">
        {data.conditions.map((c) => (
          <Condition key={c.key} opportunityId={opportunityId} condition={c} />
        ))}
      </ul>
    </section>
  );
}

/**
 * The five Release Conditions of one SOR (#1614) on their own, for whoever can open it. The database
 * says who may tick what; a reader it refuses sees nothing here.
 */
export default function ReleaseConditions({ opportunityId }) {
  const { data, error } = useQuery({
    queryKey: ["commissionConditions", opportunityId],
    queryFn: () => commissionService.getSorReleaseConditions(opportunityId),
    enabled: !!opportunityId,
    retry: false,
  });

  if (error?.code === "42501") return null;
  if (error) return <p className="text-xs text-muted-foreground">Couldn&apos;t load the Release Conditions.</p>;
  if (!data) return null;

  const other = data.missing.filter((key) => key === "contract_date" || key === "contract_value");

  return (
    <ReleaseConditionList opportunityId={opportunityId} data={data} className="border-t border-border/60 pt-3">
      {!data.eligible && <p className="text-xs text-muted-foreground">{NEVER_RELEASED}</p>}
      {data.eligible && other.length > 0 && (
        <p className="text-xs text-amber-11">Also missing: {other.map(missingLabel).join(", ")}</p>
      )}
    </ReleaseConditionList>
  );
}
