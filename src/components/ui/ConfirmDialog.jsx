import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";
import { APPROVE_CLASS } from "@/components/ui/approveClass";

/**
 * A confirmation the app draws itself.
 *
 * `window.confirm` and `window.prompt` block the whole tab, ignore the theme,
 * and cannot say anything longer than a sentence — on a canvas whose actions
 * take other rows with them ("every move drawn to or from it goes too"), the
 * consequence is the part worth reading. Pass `children` to collect something
 * alongside the question, such as the reason a locked flow is being reopened.
 *
 * It sits on the `dialog` layer, above a ModalShell record (`record`) and that
 * record's section drawer (`record-drawer`); a caller may pass another `layer`
 * (src/lib/layers.js).
 *
 * Controlled: the caller owns `open`, so the same dialog serves a queue of
 * different questions without remounting. `tone`: "destructive" (red confirm),
 * "approve" (the green Approve, as its button on the page), or the default.
 */
export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  onConfirm,
  confirmDisabled = false,
  // A message with nothing to back out of (a result to acknowledge) drops the Cancel button.
  hideCancel = false,
  className,
  footerClassName,
  layer = "dialog",
  children,
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent sheet={false} windowKind="confirm" layer={layer} className={cn("sm:max-w-md", className)}>
        {/* `pr-10` keeps the title clear of DialogContent's own close button,
            which is absolutely positioned at top-2 right-2 — on a dialog with
            roomier padding it otherwise sits on top of the title text and
            reads as unclickable. */}
        <DialogHeader className="shrink-0 pr-10">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        {children}

        <DialogFooter className={footerClassName}>
          {!hideCancel && (
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {cancelLabel}
            </Button>
          )}
          <Button
            variant={tone === "destructive" ? "destructive" : "default"}
            className={cn(tone === "approve" && APPROVE_CLASS)}
            disabled={confirmDisabled}
            onClick={() => {
              onConfirm?.();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
