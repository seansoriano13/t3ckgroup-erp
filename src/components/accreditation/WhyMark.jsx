import { Info } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/Tooltip";

/** A short mark whose hover (or focus) says why: CONTEXT.md "Hover detail". */
export default function WhyMark({ label, why }) {
  return (
    <Tooltip content={why}>
      <Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground" aria-label={label}>
        <Info size={14} />
        {label}
      </Button>
    </Tooltip>
  );
}
