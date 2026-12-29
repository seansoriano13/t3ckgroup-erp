import { useState } from "react";

import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import ModalShell from "@/components/ui/ModalShell";
import { SelectField } from "@/components/ui/SelectField";
import { REPAIR_CLOSE_STATES, REPAIR_STATE_LABELS } from "@/constants/repairs";
import { repairService } from "@/services/repairService";

import { useRepairAction } from "./useRepairAction";

/** Closing takes one of the four outcomes and one line on what was done. */
export default function CloseDialog({ item, onClose }) {
  const [state, setState] = useState("");
  const [note, setNote] = useState("");
  const { busy, run } = useRepairAction();
  const ready = state && note.trim();

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    const { ok } = await run(() => repairService.close(item.id, state, note.trim()), "Item closed.");
    if (ok) onClose();
  };

  return (
    <ModalShell
      open
      onOpenChange={(open) => !open && onClose()}
      crumbs={["Repairs", "Close item"]}
      title="Close item"
      layer="dialog-over"
      onSubmit={submit}
      actions={
        <Button type="submit" disabled={!ready || busy}>
          Close item
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="break-words text-sm font-semibold">{item.product}</p>
        <SelectField
          label="Outcome"
          placeholder="Choose an outcome"
          options={REPAIR_CLOSE_STATES.map((value) => ({ value, label: REPAIR_STATE_LABELS[value] }))}
          value={state}
          onChange={setState}
        />
        <FieldBox label="What was done" required bare>
          <Input aria-label="What was done" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </FieldBox>
      </div>
    </ModalShell>
  );
}
