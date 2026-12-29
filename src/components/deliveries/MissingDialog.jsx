import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { isShort, qtyLabel } from "@/utils/deliveryCheck";

/** "Something is missing": which lines, or a note. Lines unticked or counted short start picked. */
function Body({ lines, onCancel, onSave }) {
  const id = useId();
  const [picked, setPicked] = useState(() => new Set(lines.filter((l) => !l.ticked || isShort(l)).map((l) => l.id)));
  const [note, setNote] = useState("");
  const toggle = (lineId, on) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(lineId);
      else next.delete(lineId);
      return next;
    });
  const ready = picked.size > 0 || note.trim() !== "";

  return (
    <>
      <DialogHeader className="shrink-0 pr-10">
        <DialogTitle>What is missing?</DialogTitle>
        <DialogDescription>The Deal Owner and Purchasing are told.</DialogDescription>
      </DialogHeader>
      <ul className="max-h-[40dvh] space-y-1 overflow-y-auto">
        {lines.map((line) => (
          <li key={line.id} className="flex min-h-11 items-center gap-3">
            <Checkbox
              className="size-6"
              checked={picked.has(line.id)}
              onCheckedChange={(on) => toggle(line.id, on)}
              aria-labelledby={`${id}-${line.id}`}
            />
            <span id={`${id}-${line.id}`} className="min-w-0 break-words text-sm">
              {line.description}
              <span className="text-muted-foreground"> · {qtyLabel(line.going, line.unit)}</span>
            </span>
          </li>
        ))}
      </ul>
      <Textarea aria-label="What is missing" placeholder="Anything else to say" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" className="h-11" disabled={!ready} onClick={() => onSave({ missingLineIds: [...picked], note: note.trim() || null })}>
          Save as missing
        </Button>
      </DialogFooter>
    </>
  );
}

export default function MissingDialog({ open, onOpenChange, lines, onSave }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent sheet={false} className="sm:max-w-md">
        <Body
          lines={lines}
          onCancel={() => onOpenChange(false)}
          onSave={(answer) => {
            onSave(answer);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
