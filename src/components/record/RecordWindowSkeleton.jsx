import { Dialog } from "@/components/ui/dialog";
import { RecordModalContent } from "@/components/ui/record-modal";
import RecordSkeleton from "./RecordSkeleton";

/**
 * A record window (SOR, Task, Group Task) while its record is still on the way (#904).
 *
 * Call it, don't render it: `if (!task) return recordWindowSkeleton({ ... })`. It hands back the
 * same `<Dialog key="window">` around the same `RecordModalContent` the loaded window returns, so
 * React keeps the one window on screen and only its inside changes. Rendered as a component of its
 * own it would be a second window, and the entrance would play twice.
 */
export function recordWindowSkeleton({ label, isOpen, onClose }) {
  return (
    <Dialog key="window" open={isOpen} onOpenChange={(open) => !open && onClose?.()}>
      <RecordModalContent
        // The skeleton's own button leaves when the record lands, so focus starts on the window itself.
        focusWindow
        showCloseButton={false}
        layer="record"
        className="flex flex-col"
      >
        <RecordSkeleton label={label} onClose={onClose} />
      </RecordModalContent>
    </Dialog>
  );
}
