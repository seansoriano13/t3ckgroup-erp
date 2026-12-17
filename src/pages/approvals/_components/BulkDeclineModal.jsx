import { useState, useRef, useEffect, useCallback } from "react";
import { pluralize } from "@/utils/plural";
import ModalShell from "@/components/ui/ModalShell";
import { XSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";

export default function BulkDeclineModal({
  isOpen,
  onClose,
  selectedCount,
  onConfirm,
  isSubmitting,
}) {
  const [remarks, setRemarks] = useState("");
  const titleRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRemarks("");
      setTimeout(() => titleRef.current?.focus(), 150);
    }
  }, [isOpen]);

  const handleSubmit = useCallback((e) => {
    if (e?.preventDefault) e.preventDefault();
    if (isSubmitting) return;
    if (!remarks.trim()) return; // Require remarks for decline
    onConfirm({ remarks });
  }, [remarks, onConfirm, isSubmitting]);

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
      badge={<XSquare size={10} />}
      badgeClassName="bg-destructive text-primary-foreground"
      crumbs={["Task Approvals", "Bulk return"]}
      title={`Return ${pluralize(selectedCount, "task")}`}
      onSubmit={handleSubmit}
      bodyClassName="gap-5 py-5"
      actions={
        <Button type="submit" disabled={isSubmitting || !remarks.trim()}>
          {isSubmitting ? "Processing…" : `Return ${pluralize(selectedCount, "task")}`}
        </Button>
      }
    >
      <div tabIndex={-1} ref={titleRef} className="outline-none">
        <h2 className="text-lg font-semibold text-foreground">Return {pluralize(selectedCount, "task")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Provide feedback for returning the {pluralize(selectedCount, "selected task")}. A remark is required.
        </p>
      </div>

      <div>
        <FieldBox label="Return remarks (required)" htmlFor="bulk-decline-remarks" className="mb-2 block" />
        <Input
          id="bulk-decline-remarks"
          type="text"
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          placeholder="e.g. Please revise these tasks…"
          className="mt-1 w-full bg-card"
          required
        />
      </div>
    </ModalShell>
  );
}
