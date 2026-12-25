import ReasonDialog from "@/components/accreditation/ReasonDialog";

/** Rejecting an application, by a reviewer or the approver: it needs a reason the supplier reads. */
export default function RejectDialog({ open, onOpenChange, onConfirm }) {
  return (
    <ReasonDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Reject this application?"
      description="The supplier reads the reason on their link. This cannot be undone."
      label="Reason"
      confirmLabel="Reject"
      tone="destructive"
      onConfirm={onConfirm}
    />
  );
}
