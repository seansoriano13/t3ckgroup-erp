import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import RejectDialog from "@/components/accreditation/RejectDialog";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { Tooltip } from "@/components/ui/Tooltip";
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
        // The reason is on the wrapper: a disabled button shows no hover text of its own.
        <Tooltip content={hasNeedsFix ? undefined : "Mark a paper Needs fix first."}>
          <span className="block">
            <Button type="button" className="w-full" disabled={!hasNeedsFix || run.isPending} onClick={() => setAsking("return")}>
              Send back to supplier
            </Button>
          </span>
        </Tooltip>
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
      <RejectDialog
        open={asking === "reject"}
        onOpenChange={(open) => !open && setAsking(null)}
        onConfirm={(reason) => run.mutate(() => service.reject(id, reason))}
      />
    </div>
  );
}
