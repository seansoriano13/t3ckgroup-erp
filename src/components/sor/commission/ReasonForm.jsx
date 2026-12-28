import { useId, useState } from "react";
import { Button } from "../../ui/button";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";

/** Asks for the one reason something needs, and says who will read it. `label` names the form, `note` says what else it does. */
export default function ReasonForm({ label, placeholder, note, action, busy, onSave, onClose }) {
  const [reason, setReason] = useState("");
  const readers = useId();
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-end justify-end gap-2">
      {note && <p className="w-full text-xs text-foreground">{note}</p>}
      <FieldBox bare required label="Reason" className="w-auto min-w-[12rem] flex-1">
        <Input autoFocus required aria-describedby={readers} placeholder={placeholder} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FieldBox>
      <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      <Button type="button" variant="outline" size="sm" disabled={busy || !reason.trim()} onClick={() => onSave(reason.trim())}>{action}</Button>
      <p id={readers} className="w-full text-right text-xs text-muted-foreground">Everyone who can open this SOR can read the reason.</p>
    </div>
  );
}
