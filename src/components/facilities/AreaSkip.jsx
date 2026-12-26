import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const WIDE = "h-12 w-full text-sm font-semibold";

/** Skip an area for the day (#1857), with a reason only if there is one, or undo the skip. */
export default function AreaSkip({ area, skipped, onSkip, onUnskip }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");

  if (skipped) {
    return (
      <Button type="button" variant="outline" className={WIDE} onClick={() => onUnskip(area)}>
        Undo skip
      </Button>
    );
  }
  if (!asking) {
    return (
      <Button type="button" variant="outline" className={WIDE} onClick={() => setAsking(true)}>
        Skip today
      </Button>
    );
  }
  const send = (e) => {
    e.preventDefault();
    onSkip(area, reason.trim() || null);
    setAsking(false);
    setReason("");
  };
  return (
    <form onSubmit={send} className="space-y-3 rounded-xl border border-border p-3">
      <Input label="Reason (optional)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} autoFocus />
      <div className="flex gap-2">
        <Button type="button" variant="ghost" className="h-12" onClick={() => setAsking(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="outline" className="h-12 flex-1">
          Skip
        </Button>
      </div>
    </form>
  );
}
