/**
 * SOR modal layout. The notes pop-out (liked
 * in round 1, since dropped with its layout): a drawer that
 * slides over the right of the modal body, opened from a header button, so
 * the notes don't cost a permanent column. Parent must be `relative`.
 */
import { MessageSquare, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useHeldValue } from "@/hooks/useHeldValue";

export function NotesButton({ p, open, onToggle, className }) {
  return (
    <Button type="button" variant={open ? "secondary" : "outline"} size="sm" onClick={onToggle} aria-expanded={open} className={cn("gap-1.5", className)}>
      <MessageSquare size={13} />
      Notes
      <span className="rounded-full bg-mauve-4 px-1.5 text-[10px] font-bold tabular-nums text-mauve-11">{p.notes.length}</span>
    </Button>
  );
}

export default function NotesDrawer({ p, open, onClose }) {
  // Content stays mounted until the slide-out ends, so the panel does not empty first.
  const { held, release } = useHeldValue(open ? "open" : null);
  const shown = !!held;
  return (
    <div
      onTransitionEnd={(e) => {
        if (!open && e.target === e.currentTarget && e.propertyName === "transform") release();
      }}
      className={cn(
        "absolute inset-y-0 right-0 z-30 flex w-full max-w-[400px] flex-col border-l border-border/60 bg-popover transition-transform duration-300 ease-out-expo",
        open ? "translate-x-0 shadow-[-12px_0_32px_-16px_rgba(0,0,0,0.25)]" : "pointer-events-none translate-x-full",
      )}
      inert={!open}
    >
      {shown && (
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close notes"
          className="absolute top-2 -left-11 z-10 rounded-full bg-popover text-muted-foreground shadow-sm max-sm:hidden"
        >
          <X size={14} />
        </Button>
      )}
      {/* On a phone the drawer fills the width, so the round button above would sit off-screen: Close gets its own row inside. */}
      {shown && (
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 py-1 pr-2 pl-4 sm:hidden">
          <span className="text-sm font-semibold text-foreground">Notes</span>
          <Button type="button" variant="ghost" size="sm" onClick={onClose} className="gap-1.5 text-muted-foreground">
            <X size={14} aria-hidden="true" />
            Close
          </Button>
        </div>
      )}
      {shown && <div className="min-h-0 flex-1">{p.chatColumn}</div>}
    </div>
  );
}
