import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import Spinner from "@/components/ui/Spinner";

/**
 * A record window's inside while its record is on the way: grey bars where the header and the
 * first cards will sit, so on slow internet the window opens at the click, not when the data lands.
 * `label` is the record's name ("SOR", "Task").
 */
export default function RecordSkeleton({ label, onClose }) {
  const text = `Loading ${label}…`;
  return (
    <>
      <DialogTitle className="sr-only">{label}</DialogTitle>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => onClose?.()}
        aria-label="Close window"
        className="absolute top-4 right-4 z-10 size-8 rounded-lg max-sm:size-10"
      >
        <X size={16} />
      </Button>
      <div role="status" aria-label={`Loading ${label}`} className="flex min-h-0 flex-1 flex-col gap-5 p-6">
        <div className="space-y-2.5 pr-12">
          <div className="h-7 w-2/5 animate-pulse rounded-md bg-mauve-5" />
          <div className="h-4 w-1/4 animate-pulse rounded-md bg-mauve-4" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="h-16 animate-pulse rounded-xl bg-mauve-4" />
          <div className="h-16 animate-pulse rounded-xl bg-mauve-4" />
        </div>
        <div className="space-y-2.5">
          <div className="h-4 w-full animate-pulse rounded-md bg-mauve-4" />
          <div className="h-4 w-5/6 animate-pulse rounded-md bg-mauve-4" />
          <div className="h-4 w-2/3 animate-pulse rounded-md bg-mauve-4" />
        </div>
        <p className="flex items-center justify-center gap-2.5 py-6 text-sm font-medium text-muted-foreground">
          <Spinner size="sm" />
          {text}
        </p>
      </div>
    </>
  );
}
