import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, Mail } from "lucide-react";
import toast from "react-hot-toast";

import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { accreditationService } from "@/services/accreditationService";

const REFUSALS = {
  already_queued: "An invite email is already waiting to be sent",
  cancelled: "This invite is cancelled",
  already_cancelled: "This invite was already cancelled",
};

/** Resend and Cancel for one invite (#1555). The database decides who may, and refuses a second email. */
export default function InviteActions({ accreditationId, invite, status }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const run = (action, done) => ({
    mutationFn: () => action(invite.id),
    onSuccess: (result) => {
      if (result?.ok) toast.success(done);
      else toast.error(REFUSALS[result?.reason] ?? "That did not work");
      queryClient.invalidateQueries({ queryKey: accreditationKeys.list });
      queryClient.invalidateQueries({ queryKey: accreditationKeys.record(accreditationId) });
    },
    onError: (error) => toast.error(error.message),
  });
  const resend = useMutation(run(accreditationService.resendInvite, "Invite email queued"));
  const cancel = useMutation(run(accreditationService.cancelInvite, "Invite cancelled"));

  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" className="gap-1.5" disabled={resend.isPending} onClick={() => resend.mutate()}>
        <Mail size={14} />
        Resend email
      </Button>
      <Button type="button" variant="outline" className="gap-1.5" disabled={cancel.isPending} onClick={() => setConfirming(true)}>
        <Ban size={14} />
        Cancel invite
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Cancel this invite?"
        description={`The link sent to ${invite.email} stops working at once.${
          status === "approved" ? " It also removes Accredited and the certificate." : ""
        } This cannot be undone; you can invite the supplier again.`}
        confirmLabel="Cancel invite"
        cancelLabel="Keep it"
        tone="destructive"
        onConfirm={() => cancel.mutate()}
      />
    </div>
  );
}
