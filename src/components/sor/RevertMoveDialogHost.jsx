import RevertMoveDialog from "./RevertMoveDialog";
import { useRevertStage } from "./useRevertStage";

/** The Keep/Remove dialog plus the Revert behind it, controlled by whoever opens it (as MarkLostDialogHost is). */
export default function RevertMoveDialogHost({ opportunity, stageName = "this Stage", isOpen, onClose }) {
  const revert = useRevertStage(opportunity, { onSettled: onClose });
  return (
    <RevertMoveDialog
      isOpen={isOpen}
      stageName={stageName}
      onCancel={onClose}
      onConfirm={(progressChoice) => revert.mutate(progressChoice)}
    />
  );
}
