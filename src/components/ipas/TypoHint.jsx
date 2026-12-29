import { Lightbulb } from "lucide-react";

import { cn } from "@/lib/utils";

/** The likely cause of two amounts not agreeing (#2008), one quiet line under the warning. `hint` is from likelyTypo. */
export default function TypoHint({ hint, className }) {
  if (!hint) return null;
  return (
    <p className={cn("flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground", className)} data-testid="typo-hint">
      <Lightbulb size={14} aria-hidden="true" className="mt-px shrink-0" />
      <span className="min-w-0 break-words">{hint.text}</span>
    </p>
  );
}
