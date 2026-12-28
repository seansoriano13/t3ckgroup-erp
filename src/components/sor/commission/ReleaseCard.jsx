import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { formatPHP } from "../../../constants/sor";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import EmptyState from "../../ui/EmptyState";
import { ExternalLink } from "../../ui/external-link";
import { Input } from "../../ui/input";
import PageLoading from "../../ui/PageLoading";
import { APPROVE_CLASS } from "../../ui/approveClass";
import StatusBadge from "../../StatusBadge";
import { CONFIRMATION_STATE, cutName, formatContractDate, formatPercent, partLabel, releaseCycle, releaseName } from "./commissionView";
import ConfirmationHistory from "./ConfirmationHistory";
import DepartmentTotals from "./DepartmentTotals";
import ChargeWords from "./negligence/ChargeWords";
import { refreshCommission } from "./refreshCommission";
import { WARRANTY_HELP, beforeAndLeft } from "./warrantyView";

/** The person's answer: Received (final) or Not received with a note. */
function Confirm({ releaseId, total }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(null);
  const [note, setNote] = useState("");
  const confirm = useMutation({
    mutationFn: (received) => commissionService.confirmReceipt(releaseId, received, received ? null : note.trim()),
    onSuccess: (_data, received) => toast.success(received ? "Marked Received." : "Finance and HR have been told."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "confirmation"),
  });

  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" size="sm" disabled={confirm.isPending} onClick={() => setAsking("not")}>
        Not received
      </Button>
      <Button type="button" size="sm" className={APPROVE_CLASS} disabled={confirm.isPending} onClick={() => setAsking("received")}>
        Received
      </Button>
      {asking === "received" && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title="Confirm Received"
          description={`You got ${formatPHP(total)}. This cannot be undone.`}
          confirmLabel="Confirm Received"
          tone="approve"
          onConfirm={() => confirm.mutate(true)}
        />
      )}
      {asking === "not" && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title="Not received"
          description="Finance and HR are told, and Finance answers you."
          confirmLabel="Send"
          confirmDisabled={!note.trim()}
          onConfirm={() => confirm.mutate(false)}
        >
          <Input aria-label="What is wrong" placeholder="What is wrong?" value={note} onChange={(e) => setNote(e.target.value)} />
        </ConfirmDialog>
      )}
    </div>
  );
}

const DEPARTMENT_HINT = "The department's whole share of the pool on this release, before any adjustment. Its head also sees what each person gets.";

/**
 * One person's card on a Released Commission Release (#1617): their lines, their total, their
 * department's total (with its people, for its head) and their Received Confirmation. Their own unless `employeeId` names someone else, which the database allows
 * to the full view only (the per-person page, #1618).
 */
export default function ReleaseCard({ releaseId, employeeId = null }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["commissionReleaseCard", releaseId, employeeId],
    queryFn: () => commissionService.getReleaseCard(releaseId, employeeId),
    retry: false,
  });

  if (isLoading) return <PageLoading />;
  // No amount for them there, or not Released: the database says which, and that is all.
  if (error?.code === "P0002") return <p className="text-sm text-muted-foreground">{error.message}</p>;
  if (error) return <EmptyState icon={AlertCircle} title="Couldn't load this release" description={error.message} />;
  if (!data) return null;

  return (
    <section aria-label={`${releaseName(data)} release`} className="space-y-3 rounded-lg border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{releaseName(data)}</h2>
          <p className="text-xs text-muted-foreground">
            Released on {formatContractDate(data.releasedOn)} · Reference: {data.referenceNo}
          </p>
          {data.collectionCutoff && (
            <p className="text-xs text-muted-foreground">
              Cycle: {releaseCycle(data)} · Cut-off: {formatContractDate(data.collectionCutoff)}
            </p>
          )}
          {!data.isMine && <p className="text-xs text-muted-foreground">{data.employee?.name}</p>}
        </div>
        {data.state && <StatusBadge {...CONFIRMATION_STATE[data.state]} />}
      </div>

      <ul className="divide-y divide-border/60">
        {data.lines.map((line) => (
          <li key={line.lineId} className="flex items-baseline justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{line.clientName}</p>
              <p className="text-xs text-muted-foreground">{[line.sorNo, line.projectTitle].filter(Boolean).join(" · ")}</p>
              <p className="text-xs text-muted-foreground">{line.parts.map(partLabel).join(", ")}</p>
              {line.split && (
                <p title={WARRANTY_HELP} className="text-xs text-muted-foreground">
                  {line.part === "warranty"
                    ? [`The part kept back for the warranty (${formatPercent(line.heldPercent)} of the contract)`, beforeAndLeft(line.split)].filter(Boolean).join(". ")
                    : `${formatPHP(line.split.waits)} of ${formatPHP(line.split.full)} is kept back for the warranty (${formatPercent(line.heldPercent)} of the contract)`}
                </p>
              )}
              {line.cuts?.length > 0 && (
                <>
                  <p className="text-xs text-muted-foreground">Before cuts: {formatPHP(line.share)}</p>
                  {line.cuts.map((cut, i) => (
                    <p key={i} className="break-words text-xs text-amber-11">{cutName(cut)}: less {formatPHP(cut.amount)}. {cut.reason}</p>
                  ))}
                </>
              )}
            </div>
            <p className="font-mono text-sm tabular-nums text-foreground">{formatPHP(line.amount)}</p>
          </li>
        ))}
        {data.charges?.map((charge) => (
          <li key={`${charge.caseId}-${charge.paidOn.kind}-${charge.paidOn.year}`} className="flex items-baseline justify-between gap-3 py-2.5">
            <ChargeWords charge={charge} mine={data.isMine} />
            <p className="shrink-0 font-mono text-sm tabular-nums text-amber-11">−{formatPHP(charge.taken)}</p>
          </li>
        ))}
      </ul>
      {data.lines.length === 0 ? (
        // A head it pays nothing still sees their people below.
        <p className="text-sm text-muted-foreground">{data.isMine ? "There is no amount for you" : "There is no amount for them"} on this release.</p>
      ) : (
        <p className="flex items-baseline justify-between gap-3 border-t border-border pt-2 text-sm font-semibold text-foreground">
          <span>Total</span>
          <span className="font-mono tabular-nums">{formatPHP(data.total)}</span>
        </p>
      )}
      <DepartmentTotals departments={data.departments} title={data.isMine ? "Your department" : "Their department"} hint={DEPARTMENT_HINT} />

      {data.proofUrl && (
        <ExternalLink href={data.proofUrl} className="text-[13px] font-medium text-foreground underline underline-offset-2">
          Proof file
        </ExternalLink>
      )}
      <ConfirmationHistory history={data.history} />
      {data.canConfirm && <Confirm releaseId={releaseId} total={data.total} />}
    </section>
  );
}
