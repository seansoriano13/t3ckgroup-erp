import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** "Back to <step>": how a window that is the next step of a form returns to it (ADR 0068). */
export default function StepBackButton({ step, className, ...props }) {
  return (
    <Button type="button" variant="outline" size="sm" className={cn("h-8 gap-1.5 px-2.5 text-xs font-semibold max-sm:h-10", className)} {...props}>
      <ArrowLeft size={14} className="shrink-0" />
      Back to {step}
    </Button>
  );
}
