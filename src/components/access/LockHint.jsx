import { Lock } from "lucide-react";

import { Tooltip } from "@/components/ui/Tooltip";

/** A lock that says why on hover or focus (a Hover detail). */
export default function LockHint({ reason, size = 13 }) {
  return (
    <Tooltip content={reason}>
      <span
        tabIndex={0}
        role="img"
        aria-label={`Locked: ${reason}`}
        // It may sit on something clickable, as the picker's cards are.
        onClick={(e) => e.stopPropagation()}
        className="inline-flex shrink-0 rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Lock size={size} aria-hidden />
      </span>
    </Tooltip>
  );
}
