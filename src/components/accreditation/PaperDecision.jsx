import { useState } from "react";
import { Check, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { APPROVE_CLASS } from "@/components/ui/approveClass";
import { NotePresets } from "@/components/ui/DetailParts";
import { Textarea } from "@/components/ui/textarea";

const PRESETS = [
  "The scan is blurry.",
  "This is the wrong document.",
  "This copy has expired.",
  "The name does not match the registration.",
  "Some pages are missing.",
];

/** Approve or Decline, for a paper nobody has answered yet (or one being answered again). */
export function DecisionButtons({ busy, onApprove, onDecline }) {
  return (
    <>
      <Button type="button" size="sm" className={`max-sm:h-9 ${APPROVE_CLASS}`} disabled={busy} onClick={onApprove}>
        <Check strokeWidth={2.5} />
        Approve
      </Button>
      <Button type="button" variant="destructive" size="sm" className="max-sm:h-9" disabled={busy} onClick={onDecline}>
        <X strokeWidth={2.5} />
        Decline
      </Button>
    </>
  );
}

/** The remarks a decline needs, written under the paper itself so the file stays in view. */
export function DeclineRemarks({ paper, busy, onCancel, onConfirm }) {
  const [text, setText] = useState("");
  const remarks = text.trim();
  return (
    <div
      role="group"
      aria-label={`Decline ${paper.label}`}
      className="space-y-3 rounded-lg border border-border bg-muted/50 p-3 duration-150 animate-in fade-in-0 slide-in-from-top-1"
      onKeyDown={(e) => {
        // Closes the remarks, not the record window.
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <Textarea
        autoFocus
        label="Remarks"
        placeholder="What is wrong, and what should the supplier send instead?"
        maxLength={500}
        containerClassName="bg-card"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <NotePresets presets={PRESETS} onPick={(line) => setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${line}` : line))} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {paper.group_no === 2 ? "Purchasing and the supplier can read these remarks." : "The supplier reads these remarks on their link."}
        </p>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" className="max-sm:h-9" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" size="sm" className="max-sm:h-9" disabled={busy || !remarks} onClick={() => onConfirm(remarks)}>
            Decline paper
          </Button>
        </div>
      </div>
    </div>
  );
}
