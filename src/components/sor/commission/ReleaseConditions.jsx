import { Fragment, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { cn } from "@/lib/utils";
import { commissionService } from "../../../services/commissionService";
import { formatPHP } from "../../../constants/sor";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";
import { Tooltip } from "../../ui/Tooltip";
import { NEVER_RELEASED, RELEASE_CONDITIONS, formatContractDate, formatDay as day, formatPercent, missingLabel } from "./commissionView";
import { refreshCommission } from "./refreshCommission";
import UndoForm from "./UndoForm";
import { useFocusBack } from "./useFocusBack";
import WarrantyHold, { WarrantyHistory } from "./WarrantyHold";

const HELD_HELP = "What the client keeps until the warranty ends. The SOR counts as collected without it, and the same part of every share waits until the client returns it.";

/** One Release Condition: where it stands, its tick or undo for those who may, and past undos. */
function Condition({ opportunityId, condition }) {
  const queryClient = useQueryClient();
  const [collectedOn, setCollectedOn] = useState("");
  const [undoing, setUndoing] = useState(false);
  const undoButton = useFocusBack(undoing);
  const [heldBack, setHeldBack] = useState("");
  const heldId = useId();
  const { label, who } = RELEASE_CONDITIONS[condition.key];
  const isCollection = condition.key === "full_collection";
  const isApproval = condition.key === "management_approval";
  const badHeld = heldBack !== "" && !(Number(heldBack) >= 0);

  const change = useMutation({
    mutationFn: (run) => run(),
    onSuccess: () => {
      setUndoing(false);
      setHeldBack("");
      setCollectedOn("");
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "conditions"),
  });

  const tick = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Tick ${label}`}
      disabled={change.isPending || (isCollection && (!collectedOn || badHeld))}
      onClick={() => change.mutate(() => commissionService.tickReleaseCondition(opportunityId, condition.key, isCollection ? collectedOn : null, Number(heldBack) || null))}
    >
      Tick
    </Button>
  );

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
          {condition.canTick && !condition.done && !isCollection && tick}
          {condition.canUndo && !undoing && (
            <Button ref={undoButton} type="button" variant="ghost" size="sm" aria-label={`Undo ${label}`} onClick={() => setUndoing(true)}>
              Undo
            </Button>
          )}
        </div>
      </div>

      {condition.canTick && !condition.done && isCollection && (
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <FieldBox bare required label="Client finished paying">
            <Input type="date" required aria-label="Date the client finished paying" value={collectedOn} onChange={(e) => setCollectedOn(e.target.value)} />
          </FieldBox>
          <FieldBox bare label="Kept back for the warranty" hint="optional" htmlFor={heldId}>
            <Tooltip content={HELD_HELP}>
              <Input id={heldId} type="number" inputMode="decimal" min={0} step={0.01} placeholder="Amount in pesos" aria-invalid={badHeld} value={heldBack} onChange={(e) => setHeldBack(e.target.value)} />
            </Tooltip>
          </FieldBox>
          {tick}
        </div>
      )}

      {undoing && condition.canUndo && (
        <UndoForm label={label} action="Undo tick" busy={change.isPending} onClose={() => setUndoing(false)}
          onUndo={(reason) => change.mutate(() => commissionService.undoReleaseCondition(opportunityId, condition.key, reason))} />
      )}

      {condition.history?.map((h) => (
        <p key={h.undoneAt} className="text-xs text-muted-foreground">
          {isApproval ? "Approved" : "Ticked"} by {h.by?.name} on {day(h.at)}
          {h.collectedOn && `, paid ${formatContractDate(h.collectedOn)}`}
          {h.heldPercent != null && `, ${formatPercent(h.heldPercent)} of the contract kept back${h.held != null ? ` (${formatPHP(h.held)})` : ""}`}
          , {isApproval ? "cleared" : "undone"} by {h.undoneBy?.name ?? "the system"} on {day(h.undoneAt)}{h.reason && `: ${h.reason}`}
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
          <Fragment key={c.key}>
            <Condition opportunityId={opportunityId} condition={c} />
            {c.key === "full_collection" && data.warrantyHold && <WarrantyHold opportunityId={opportunityId} hold={data.warrantyHold} />}
            {c.key === "full_collection" && data.warrantyHistory && (
              <li aria-label="Warranty Hold" className="space-y-1.5 py-2.5">
                <p className="text-sm font-medium text-foreground">Warranty Hold</p>
                <WarrantyHistory history={data.warrantyHistory} />
              </li>
            )}
          </Fragment>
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
