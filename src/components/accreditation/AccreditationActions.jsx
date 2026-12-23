import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import ReasonDialog from "@/components/accreditation/ReasonDialog";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { accreditationService as service } from "@/services/accreditationService";

/** The reviewer's moves on the whole application: send it back, or reject it (#1549). */
export default function AccreditationActions({ id, status, hasNeedsFix, onChanged }) {
  const [asking, setAsking] = useState(null);
  const [error, setError] = useState(null);
  const run = useMutation({
    mutationFn: (action) => action(),
    onMutate: () => setError(null),
    onSuccess: onChanged,
    onError: (e) => setError(e.message),
  });
  if (status !== "under_review" && status !== "returned") return null;

  return (
    <div className="space-y-2">
      {status === "under_review" && (
        <span className="block" title={hasNeedsFix ? undefined : "Mark a paper Needs fix first."}>
          <Button type="button" className="w-full" disabled={!hasNeedsFix || run.isPending} onClick={() => setAsking("return")}>
            Send back to supplier
          </Button>
        </span>
      )}
      <Button type="button" variant="outline" className="w-full" disabled={run.isPending} onClick={() => setAsking("reject")}>
        Reject application
      </Button>
      {error && (
        <p role="alert" className="text-xs font-semibold text-destructive">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={asking === "return"}
        onOpenChange={(open) => !open && setAsking(null)}
        title="Send back to the supplier?"
        description="The supplier sees the papers marked Needs fix, with their notes, and re-sends only those."
        confirmLabel="Send back"
        onConfirm={() => run.mutate(() => service.sendBack(id))}
      />
      <ReasonDialog
        open={asking === "reject"}
        onOpenChange={(open) => !open && setAsking(null)}
        title="Reject this application?"
        description="The supplier reads the reason on their link. This cannot be undone."
        label="Reason"
        confirmLabel="Reject"
        tone="destructive"
        onConfirm={(reason) => run.mutate(() => service.reject(id, reason))}
      />
    </div>
  );
}
