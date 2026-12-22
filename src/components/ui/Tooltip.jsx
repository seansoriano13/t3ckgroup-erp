"use client";

import * as React from "react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { cn } from "@/lib/utils";

/**
 * Tooltip component for consistent premium UI hints.
 * 
 * Props:
 *  children  - The trigger element
 *  content   - The tooltip content (string or ReactNode)
 *  side      - "top" | "right" | "bottom" | "left" (default: "top")
 *  align     - "start" | "center" | "end" (default: "center")
 *  className - optional extra classes for the content
 */

// Base UI reads the open delay on the trigger (the Root ignores it). Inside the
// app-wide provider a trigger's own `delay` still wins for the first hover, and
// moving to a neighbour within TOOLTIP_GROUP_TIMEOUT_MS opens it at once, which
// is also what flags the popup `data-instant` so it skips the grow motion.
const FIRST_HOVER_DELAY_MS = 300;
const TOOLTIP_GROUP_TIMEOUT_MS = 400;

/** Mount once near the root so tooltips next to each other open instantly. */
export function TooltipProvider({ children }) {
  return (
    <TooltipPrimitive.Provider delay={FIRST_HOVER_DELAY_MS} timeout={TOOLTIP_GROUP_TIMEOUT_MS}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

export function Tooltip({
  children,
  content,
  side = "top",
  align = "center",
  delay = FIRST_HOVER_DELAY_MS,
  className,
  ...props
}) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  if (!content) return children;

  return (
    <TooltipPrimitive.Root {...props}>
      <TooltipPrimitive.Trigger delay={delay} render={children} />
      {mounted && (
        <TooltipPrimitive.Portal container={document.body}>
          <TooltipPrimitive.Positioner 
            side={side} 
            align={align} 
            sideOffset={8} 
            className="z-tooltip"
          >
            <TooltipPrimitive.Popup
              className={cn(
                // Grows from the side nearest the trigger. Base UI marks a move
                // between tooltips `data-instant`, which skips the motion.
                "z-tooltip origin-(--transform-origin) overflow-visible rounded-lg bg-slate-900 px-3 py-2 text-[11px] font-bold text-white shadow-2xl select-none max-w-[260px] break-words border border-slate-800 outline-none transition-[opacity,scale] duration-[125ms] ease-out-expo data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:scale-97 data-ending-style:opacity-0 data-instant:duration-0",
                className
              )}
            >
              {content}
              <TooltipPrimitive.Arrow className="fill-slate-900" />
            </TooltipPrimitive.Popup>
          </TooltipPrimitive.Positioner>
        </TooltipPrimitive.Portal>
      )}
    </TooltipPrimitive.Root>
  );
}
