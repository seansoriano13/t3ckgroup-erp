import { useState } from "react";
import { Button } from "../../ui/button";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";

/** Asks why something ticked or recorded is undone. The reason stays on record. */
export default function UndoForm({ label, action, busy, onUndo, onClose }) {
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-wrap items-end justify-end gap-2">
      <FieldBox plain bare required label="Reason" className="w-auto min-w-[12rem] flex-1">
        <Input required aria-label={`Reason for undoing ${label}`} placeholder="Why is this being undone?" value={reason} onChange={(e) => setReason(e.target.value)} />
      </FieldBox>
      <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      <Button type="button" variant="outline" size="sm" disabled={busy || !reason.trim()} onClick={() => onUndo(reason)}>{action}</Button>
      <p className="w-full text-right text-xs text-muted-foreground">Everyone who can open this SOR can read it.</p>
    </div>
  );
}
