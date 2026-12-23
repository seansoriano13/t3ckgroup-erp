import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { CUTOFF_HELP, CYCLE_HELP, formatContractDate, formatDay, releaseCycle, releaseName } from "./commissionView";
import { refreshCommission } from "./refreshCommission";

function ChangeCutoff({ release, onClose }) {
  const queryClient = useQueryClient();
  const [cutoff, setCutoff] = useState(release.collectionCutoff);
  const change = useMutation({
    mutationFn: () => commissionService.setReleaseCutoff(release.id, cutoff),
    onSuccess: () => toast.success("Cut-off changed."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "release"),
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Change the cut-off of ${releaseName(release)}`}
      description="Ready SORs collected by this day join the draft at once. SORs collected later leave it, and an approved line that leaves loses its approval."
      confirmLabel="Change cut-off"
      confirmDisabled={!cutoff || cutoff < release.coverageEnd || cutoff === release.collectionCutoff}
      onConfirm={() => change.mutate()}
    >
      <div className="space-y-2">
        <Input type="date" aria-label="Cut-off" min={release.coverageEnd} value={cutoff} onChange={(e) => setCutoff(e.target.value)} />
        <p className="text-xs text-muted-foreground">Not before the cycle ends on {formatContractDate(release.coverageEnd)}.</p>
      </div>
    </ConfirmDialog>
  );
}

/**
 * A release's Commission Cycle and Collection Cut-off (#1899). On a Draft, whoever manages it can move
 * the cut-off; the 2026 catch-up's date is fixed. Every move stays listed.
 */
export default function ReleaseDates({ release, canManage }) {
  const [changing, setChanging] = useState(false);

  return (
    <div className="text-xs text-muted-foreground">
      <p title={CYCLE_HELP}>Cycle: {releaseCycle(release)}</p>
      <div className="flex flex-wrap items-center gap-x-2">
        <p title={CUTOFF_HELP}>Cut-off: {formatContractDate(release.collectionCutoff)}</p>
        {canManage && release.kind !== "catch_up" && (
          <Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={() => setChanging(true)}>
            Change cut-off
          </Button>
        )}
      </div>
      {release.cutoffChanges?.map((c) => (
        <p key={c.at}>
          Cut-off moved from {formatContractDate(c.from)} to {formatContractDate(c.to)} by {c.by?.name}, {formatDay(c.at)}
        </p>
      ))}
      {changing && <ChangeCutoff release={release} onClose={() => setChanging(false)} />}
    </div>
  );
}
