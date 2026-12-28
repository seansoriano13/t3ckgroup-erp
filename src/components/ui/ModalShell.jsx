import { useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Maximize2, Minimize2, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RECORD_MODAL_CLASS } from "@/components/ui/record-modal";
import CopyLinkButton from "@/components/ui/CopyLinkButton";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { RecordBackButton, RecordOnScreen } from "@/components/record/recordBack";
import { useUnsavedRecordWork } from "@/hooks/useRecordTrail";

// Panel widths. `compact` is a short form or confirm step; `wide` is a record
// (IPAS, Transmittal, Packing List, Canvass). Expanded is the same for both:
// 16px inset on every side, so the panel grows in width and in height.
const SIZE_CLASS = {
  compact: "w-[680px]",
  wide: "w-[1100px]",
  // The record window: the RecordModal size, and the full screen on a phone.
  record: RECORD_MODAL_CLASS,
};

const EXPANDED_CLASS =
  "!top-4 !-translate-y-0 h-[calc(100dvh-2rem)] max-h-none !w-[calc(100vw-2rem)] !max-w-none sm:!max-w-none";

const STORAGE_KEY = "modal-shell:expanded";

// The last Expand choice lasts for the session so a record opened after
// another one comes up the same size. Storage can throw (private window,
// blocked site data), so every access is guarded.
function readExpanded() {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeExpanded(value) {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, value ? "1" : "0");
  } catch {
    // no storage: the choice simply isn't remembered
  }
}

/**
 * The shared modal shell (DESIGN.md "Pages → Container rule"), used by every
 * Purchasing tab and the Calendar form: the LogTask layout. Header with a badge and a breadcrumb
 * (`crumbs`: tab, then the action or record reference), optional
 * `headerActions` before Expand and Close, a scrolling body, and a gray footer
 * with "Esc to cancel", a Cancel button and the `actions` of the step.
 *
 * `badge` is a module letter or small icon; it defaults to the Purchasing "P";
 * `badgeClassName` recolors it. `escLabel` is the hint after the Esc key.
 *
 * A record window that replaced another shows "Back to …" first (ADR 0068); `recordName` is what the
 * next one's Back calls this window, when its crumbs joined would not say it.
 *
 * `title` is the dialog's accessible name; it defaults to the last crumb, so pass a
 * fuller one ("File TGIPAS_049?") where the crumb alone would not say what is asked.
 * A `wide` record carries `data-modal-shell="wide"`, so code that asks "is another
 * dialog open?" can tell the record itself from a dialog opened over it.
 *
 * `size`: "compact" (680px), "wide" (1100px) or "record" (the record window:
 * RecordModal size, filling the screen on a phone, with no footer bar and no
 * Expand; the X and Esc close it, and `actions`, `cancelLabel` and `footerStart`
 * are not drawn). `expandable` adds the Expand
 * button, which grows the panel to the full window in width and height.
 * Pass `onSubmit` to wrap body and footer in a form, so a `type="submit"`
 * action submits it. `cancelLabel={null}` hides Cancel for a record that only
 * closes. `footerStart` sits on the left of the footer, after the Esc hint.
 * `actionsRef` (a callback ref) hands back the footer's actions node, so a form
 * that owns its own buttons can portal them into the footer.
 *
 * `step` (ADR 0068) makes this window the next step of the form that opens it: that form steps out of
 * sight, keeping what was typed, and "Back to <step>", Esc and Cancel return to it. `windowKind`
 * overrides what the window counts as: a record that is not record-sized passes "record", a one-line
 * question passes "confirm".
 *
 * `layer` (src/lib/layers.js): a wide or record window sits on `record`, so its section
 * drawer (`record-drawer`) and the small dialogs opened from it (`dialog`) stack above it;
 * any other size sits on `dialog`. Pass `dialog-over` for one opened from a dialog.
 *
 * `exitFirst` is for a window that exists only because of its address (`/purchasing/ipas/:id`): closing it
 * leaves that address, which takes the whole window off the screen in one frame. With it, the window
 * plays its closing animation first and `onOpenChange(false)` is called when that ends.
 *
 * `dirty` (with `discardWhat`, e.g. "IPAS") makes every way of closing (Esc, the X, Cancel, a
 * click outside) ask "Discard this IPAS?" first while anything was set on a raise form.
 */
export default function ModalShell({
  open,
  onOpenChange,
  badge = "P",
  badgeClassName,
  escLabel,
  crumbs = [],
  title,
  recordName,
  size = "compact",
  expandable = false,
  headerActions,
  actions,
  footerStart,
  actionsRef,
  cancelLabel = "Cancel",
  exitFirst = false,
  dirty = false,
  discardWhat = "",
  onSubmit,
  className,
  bodyClassName,
  layer,
  windowKind,
  step,
  children,
}) {
  const [expanded, setExpanded] = useState(readExpanded);
  const [discarding, setDiscarding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const windowRef = useRef(null);

  const toggleExpanded = () => {
    setExpanded((prev) => {
      writeExpanded(!prev);
      return !prev;
    });
  };

  const isRecord = size === "record";
  // A closing request asks first while the form has something in it.
  const requestOpenChange = (next) => {
    if (!next && dirty) setDiscarding(true);
    else if (!next && exitFirst) setLeaving(true);
    else onOpenChange?.(next);
  };
  const close = () => requestOpenChange(false);
  useUnsavedRecordWork(isRecord && open && dirty, discardWhat || "form");
  const heading = title || crumbs[crumbs.length - 1] || "Purchasing";
  const Frame = onSubmit ? "form" : "div";
  const frameProps = onSubmit ? { onSubmit } : {};

  return (
    <>
    <Dialog
      open={open && !leaving}
      onOpenChange={requestOpenChange}
      onOpenChangeComplete={(isOpen) => !isOpen && leaving && onOpenChange?.(false)}
    >
      <DialogContent
        ref={windowRef}
        // First focus goes to the window, not the first header control, so no
        // focus ring shows until Tab. A field with autoFocus still keeps focus.
        initialFocus={windowRef}
        showCloseButton={false}
        data-modal-shell={size}
        windowKind={windowKind ?? (isRecord ? "record" : "panel")}
        step={step}
        // `data-expanded` lets a form inside grow a field when the window is expanded.
        data-expanded={(expandable && !isRecord && expanded) || undefined}
        layer={layer ?? (size === "wide" || isRecord ? "record" : "dialog")}
        className={cn(
          "group/modal-shell flex flex-col gap-0 overflow-hidden rounded-2xl p-0 shadow-[0_10px_40px_-10px_rgba(0,0,0,0.15)] max-w-[95vw] sm:max-w-[calc(100vw-2rem)] max-h-[90dvh]",
          SIZE_CLASS[size],
          expandable && !isRecord && expanded && EXPANDED_CLASS,
          className,
        )}
      >
        <DialogTitle className="sr-only">{heading}</DialogTitle>
        {isRecord && open && !leaving && <RecordOnScreen name={recordName ?? (crumbs.length ? crumbs.join(" ") : heading)} />}

        <div className={cn("flex shrink-0 items-center justify-between border-b border-mauve-3/40 px-5 pt-4 pb-2", isRecord && "laptop:h-12 laptop:py-0")}>
          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
          >
            {isRecord && <RecordBackButton />}
            {step && (
              <Button type="button" variant="outline" size="sm" onClick={close} className="h-8 gap-1.5 px-2.5 text-xs font-semibold max-sm:h-10">
                <ArrowLeft size={14} className="shrink-0" />
                Back to {step}
              </Button>
            )}
            <div
              data-modal-shell-badge
              aria-hidden="true"
              className={cn("flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded bg-foreground text-[9px] font-bold text-background", badgeClassName)}
            >
              {badge}
            </div>
            {crumbs.map((crumb, i) => (
              // Phones show only the last crumb, so it has room to read instead of every crumb cut to "S…".
              <span
                key={`${i}-${crumb}`}
                className={cn("flex min-w-0 items-center gap-2", i < crumbs.length - 1 && "max-sm:hidden")}
              >
                <ChevronRight size={11} className="shrink-0 text-mauve-6" />
                <span
                  className={cn(
                    "truncate",
                    i === crumbs.length - 1
                      ? "font-medium text-muted-foreground/80"
                      : "text-muted-foreground",
                  )}
                >
                  {crumb}
                </span>
              </span>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
            <CopyLinkButton className="h-auto w-auto rounded-md p-1.5 hover:bg-muted/80" />
            {expandable && !isRecord && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={toggleExpanded}
                className="h-auto w-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
                title={expanded ? "Collapse" : "Expand"}
                aria-label={expanded ? "Collapse" : "Expand"}
              >
                {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={close}
              className="h-auto w-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
              aria-label="Close window"
            >
              <X size={15} />
            </Button>
          </div>
        </div>

        <Frame {...frameProps} className="flex min-h-0 flex-1 flex-col">
          <div
            data-modal-shell-body
            className={cn(
              "flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-3",
              bodyClassName,
            )}
          >
            {children}
          </div>

          {!isRecord && (
            <div className="flex shrink-0 items-center justify-between max-md:flex-wrap max-md:gap-y-2 border-t border-border bg-muted/30 px-5 py-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]">
              <div className="flex items-center gap-4 text-[10px] font-medium text-muted-foreground">
                <span className="hidden items-center gap-1.5 sm:flex">
                  <kbd className="rounded border border-border bg-muted/80 px-1.5 py-0.5 font-sans text-[9px] text-muted-foreground">
                    Esc
                  </kbd>
                  <span>{escLabel ?? (step ? "to go back" : "to cancel")}</span>
                </span>
                {footerStart}
              </div>
              <div ref={actionsRef} className="flex items-center gap-2.5 max-md:ml-auto max-md:flex-wrap max-md:justify-end">
                {cancelLabel !== null && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={close}
                    className="h-8 rounded-lg px-4 text-sm font-bold text-muted-foreground/80 hover:text-foreground"
                  >
                    {cancelLabel}
                  </Button>
                )}
                {actions}
              </div>
            </div>
          )}
        </Frame>
      </DialogContent>
    </Dialog>
    <ConfirmDialog
      open={discarding}
      onOpenChange={setDiscarding}
      title={`Discard this ${discardWhat || "form"}?`}
      description="What you entered will be lost."
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      tone="destructive"
      onConfirm={() => {
        setDiscarding(false);
        if (exitFirst) setLeaving(true);
        else onOpenChange?.(false);
      }}
    />
    </>
  );
}
