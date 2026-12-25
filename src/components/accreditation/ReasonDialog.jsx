import { useState } from "react";

import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { Textarea } from "@/components/ui/textarea";

/** A confirmation that cannot go ahead without a written reason. */
export default function ReasonDialog({ open, onOpenChange, title, description, label, placeholder, confirmLabel, tone, onConfirm }) {
  const [text, setText] = useState("");
  const change = (next) => {
    if (!next) setText("");
    onOpenChange(next);
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={change}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      tone={tone}
      confirmDisabled={!text.trim()}
      onConfirm={() => onConfirm(text.trim())}
    >
      <Textarea label={label} placeholder={placeholder} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
    </ConfirmDialog>
  );
}
