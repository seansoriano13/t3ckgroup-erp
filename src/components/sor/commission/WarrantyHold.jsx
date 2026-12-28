import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { formatPHP } from "../../../constants/sor";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";
import { Tooltip } from "../../ui/Tooltip";
import WarningLine from "../../ui/WarningLine";
import { formatContractDate, formatDay, formatPercent, waitingReasons } from "./commissionView";
import { Segmented } from "./parts";
import { refreshCommission } from "./refreshCommission";
import { ReleaseName } from "./ReleaseFacts";
import UndoForm from "./UndoForm";
import { COVERS_CONTRACT, WARRANTY_HELP, warrantyBadge } from "./warrantyView";

const CAME_BACK = [
  { value: "all", label: "All of it" },
  { value: "part", label: "Part of it" },
  { value: "none", label: "None of it" },
];

/** What the client returned: all of it, part of it, or nothing. Less than all needs a reason. */
function RecordReturn({ opportunityId, held, busy, save, onClose }) {
  const [came, setCame] = useState("all");
  const [returnedOn, setReturnedOn] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const ids = useId();
  const number = Number(amount);
  const badAmount = came === "part" && !(number > 0 && number < held);
  const missing = (came !== "none" && !returnedOn) || badAmount || (came !== "all" && !reason.trim());

  return (
    <div className="space-y-3 rounded-lg border border-border/60 p-3">
      <Segmented label="What came back" options={CAME_BACK} value={came} onChange={setCame} />
      <div className="grid gap-3 sm:grid-cols-2">
        {came !== "none" && (
          <FieldBox bare required label="Date returned" htmlFor={`${ids}-date`}>
            <Input id={`${ids}-date`} type="date" required value={returnedOn} onChange={(e) => setReturnedOn(e.target.value)} />
          </FieldBox>
        )}
        {came === "part" && (
          <FieldBox bare required label="Amount that came back" htmlFor={`${ids}-amount`}>
            <Input id={`${ids}-amount`} type="number" inputMode="decimal" min={0} step={0.01} required aria-invalid={amount !== "" && badAmount} title={`Less than the ${formatPHP(held)} kept back`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </FieldBox>
        )}
        {came !== "all" && (
          <FieldBox bare required label="Reason" htmlFor={`${ids}-reason`} className="sm:col-span-2">
            <Input id={`${ids}-reason`} required placeholder="Why did the client not return all of it?" value={reason} onChange={(e) => setReason(e.target.value)} />
          </FieldBox>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {came !== "all" && <p className="mr-auto text-xs text-muted-foreground">Everyone who can open this SOR can read the reason.</p>}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || missing}
          onClick={() => save(() => commissionService.recordWarrantyReturn(opportunityId, {
            returnedOn: came === "none" ? null : returnedOn,
            amount: came === "all" ? null : came === "none" ? 0 : number,
            reason: came === "all" ? null : reason.trim(),
          }))}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/** The release the waiting part is on or will join, and why not an earlier one. */
function NextRelease({ hold }) {
  const { schedule, state } = hold;
  if (state !== "returned" || !schedule) return null;
  return (
    <div className="text-xs text-muted-foreground">
      <span className="inline-flex flex-wrap items-center gap-1.5">Release: <ReleaseName schedule={schedule} expected /></span>
      {waitingReasons(schedule).map((reason) => <p key={reason}>{reason}</p>)}
    </div>
  );
}

/** Every return that was undone, with what it said. Pesos came for the full view only. */
export function WarrantyHistory({ history }) {
  return history.map((h) => (
    <p key={h.undoneAt} className="text-xs break-words text-muted-foreground">
      Recorded by {h.by?.name} on {formatDay(h.at)}: {h.returnedOn
        ? `returned ${formatContractDate(h.returnedOn)}, ${formatPercent(h.percent)} of the contract${h.returned != null ? ` (${formatPHP(h.returned)})` : ""}`
        : "nothing came back"}
      {h.note && ` (${h.note})`}
      , undone by {h.undoneBy?.name} on {formatDay(h.undoneAt)}{h.reason && `: ${h.reason}`}
    </p>
  ));
}

/**
 * The part of the contract the client keeps back until the warranty ends (#1912), among the Release Conditions:
 * where it stands, and for Finance what came back. `hold` has pesos for the full view only.
 */
export default function WarrantyHold({ opportunityId, hold }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(null);
  const change = useMutation({
    mutationFn: (run) => run(),
    onSuccess: () => setOpen(null),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "conditions"),
  });
  const partly = hold.state === "returned" && hold.returnedPercent < hold.percent;

  return (
    <li aria-label="Warranty Hold" className="space-y-1.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
        <div className="min-w-0">
          <Tooltip content={WARRANTY_HELP}>
            <p tabIndex={0} className="w-fit rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              Warranty Hold <span className="text-xs font-normal text-muted-foreground">· {formatPercent(hold.percent)} of the contract{hold.held != null && `, ${formatPHP(hold.held)}`}</span>
            </p>
          </Tooltip>
          {hold.by && (
            <p className="text-xs text-muted-foreground">
              {hold.by.name} · {formatDay(hold.at)}
              {hold.returnedOn && ` · returned ${formatContractDate(hold.returnedOn)}`}
              {partly && ` · ${formatPercent(hold.returnedPercent)} of the contract${hold.returned != null ? `, ${formatPHP(hold.returned)}` : ""}`}
            </p>
          )}
          {hold.reason && <p className="text-xs break-words text-muted-foreground">{hold.reason}</p>}
          <NextRelease hold={hold} />
          {hold.coversContract && <WarningLine>{COVERS_CONTRACT}</WarningLine>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <StatusBadge {...warrantyBadge(hold)} />
          {hold.canRecord && open !== "record" && (
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen("record")}>Record return</Button>
          )}
          {hold.canUndo && open !== "undo" && (
            <Button type="button" variant="ghost" size="sm" aria-label="Undo what was returned" onClick={() => setOpen("undo")}>Undo</Button>
          )}
        </div>
      </div>

      {open === "record" && hold.canRecord && <RecordReturn opportunityId={opportunityId} held={hold.held} busy={change.isPending} save={change.mutate} onClose={() => setOpen(null)} />}
      {open === "undo" && hold.canUndo && (
        <UndoForm label="what was returned" action="Undo" busy={change.isPending} onClose={() => setOpen(null)}
          onUndo={(reason) => change.mutate(() => commissionService.undoReleaseCondition(opportunityId, "warranty_return", reason))} />
      )}
      <WarrantyHistory history={hold.history} />
    </li>
  );
}
