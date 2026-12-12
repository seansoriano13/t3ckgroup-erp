import { useState, useRef, useEffect, useCallback } from "react";
import { pluralize } from "@/utils/plural";
import ModalShell from "@/components/ui/ModalShell";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";

export default function BulkVerifyModal({
  isOpen,
  onClose,
  selectedCount,
  onConfirm,
  isSubmitting,
}) {
  const [notes, setNotes] = useState("");
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const titleRef = useRef(null);

  // Reset form state during render when modal transitions from closed to open.
  // This avoids calling setState inside useEffect, which triggers cascading re-renders.
  if (isOpen && !prevIsOpen) {
    setPrevIsOpen(true);
    setNotes("");
  } else if (!isOpen && prevIsOpen) {
    setPrevIsOpen(false);
  }

  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => titleRef.current?.focus(), 150);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  const handleSubmit = useCallback((e) => {
    if (e?.preventDefault) e.preventDefault();
    if (isSubmitting) return;
    onConfirm({ notes });
  }, [notes, onConfirm, isSubmitting]);

  // Keyboard shortcut Ctrl+Enter to submit
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        handleSubmit();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isOpen, handleSubmit]);

  return (
    <ModalShell
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
      size="compact"
      badge={<ShieldCheck size={10} />}
      badgeClassName="bg-blue-9 text-primary-foreground"
      crumbs={["Task Approvals", "Bulk HR verification"]}
      title={`Verify ${pluralize(selectedCount, "task")}`}
      onSubmit={handleSubmit}
      bodyClassName="gap-5 py-5"
      actions={
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "Verifying…" : `Verify & sign ${pluralize(selectedCount, "task")}`}
        </Button>
      }
    >
      <div tabIndex={-1} ref={titleRef} className="outline-none">
        <h2 className="text-lg font-semibold text-foreground">Verify {pluralize(selectedCount, "task")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          HR sign-off for {pluralize(selectedCount, "task")}. This does <span className="font-semibold text-foreground">not</span> change
          grades. It marks them as officially verified for payroll, and the grades and remarks set by Heads stay as they are.
        </p>
      </div>

      <div>
        <FieldBox label="HR verification notes (optional)" htmlFor="bulk-verify-notes" className="mb-2 block" />
        <Input
          id="bulk-verify-notes"
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="e.g. Verified for April payroll cycle"
          className="mt-1 w-full bg-card"
        />
      </div>
    </ModalShell>
  );
}
