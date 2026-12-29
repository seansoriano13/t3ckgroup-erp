import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "./drawer";
import { RecordBackButton, RecordOnScreen } from "@/components/record/recordBack";

/**
 * The slide-over (DESIGN.md "Pages → Container rule"): one record picked from a
 * list, slid in from the right over it.
 *
 * Header: the record's identity (`icon`, a `crumb` that closes back to the
 * list, `identity(record)` → `{ ref, title, badge, subtitle }`; `monoRef: false`
 * when `ref` is a plain word rather than a record number), a position
 * count with previous / next (also J / K), an "Open full" button when
 * `onOpenFull` is given (hidden below 768px unless `openFullOnPhone`; the Approval Center phone header has no room), optional `headerActions(record)` before it, and Close. `children(record)` renders a
 * `SlideOverBody` and, usually, a `SlideOverFooter`.
 *
 * The last record stays rendered while the panel slides shut, and focus lands
 * on the panel itself rather than its first button, so a bare Enter reaches a
 * decision shortcut instead of clicking the crumb.
 *
 * `instant` skips the slide on opening (a keyboard open); closing still slides.
 * `overModal` lifts it to the `record-drawer` layer, above the record window it is opened from. Without
 * it the panel is a record itself (ADR 0068): it shows "Back to …" after replacing another, and the
 * next one's Back calls it `recordName` (else its `ref`, or its title when `ref` is a plain word).
 */
export default function SlideOver({
  record,
  icon: Icon,
  crumb,
  identity,
  index = 0,
  total = 1,
  onStep,
  onClose,
  onOpenFull,
  openFullLabel = "Open full",
  openFullOnPhone = false,
  headerActions,
  overModal = false,
  recordName,
  instant = false,
  children,
}) {
  // A lone record (no list to step through) shows no position count or arrows.
  const stepping = total > 1;
  const [shown, setShown] = useState(record);
  if (record && record !== shown) setShown(record);
  const current = record || shown;
  const focusRef = useRef(null);

  useEffect(() => {
    if (!record) return;
    const onKey = (e) => {
      const t = e.target;
      if (t?.tagName === "INPUT" || t?.tagName === "TEXTAREA" || t?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!stepping) return;
      if (e.key === "j" && index < total - 1) onStep(1);
      if (e.key === "k" && index > 0) onStep(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [record, stepping, index, total, onStep]);

  const who = current ? identity(current) : null;

  return (
    <Drawer open={!!record} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent windowKind={overModal ? "panel" : "record"} layer={overModal ? "record-drawer" : "drawer"} className={cn("w-[560px] max-md:w-full", instant && "duration-0 data-ending-style:duration-300")} initialFocus={focusRef}>
        {current && (
          <div ref={focusRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
            {!overModal && record && <RecordOnScreen name={recordName ?? (who.monoRef === false ? who.title : who.ref)} />}
            {/* On a phone Back has its own line, so the crumb keeps its width. */}
            {!overModal && <RecordBackButton className="mx-4 mt-3 max-w-[calc(100%-2rem)] self-start max-sm:max-w-[calc(100%-2rem)] md:hidden" />}
            <div className="flex items-start gap-3 border-b border-border px-6 py-5 max-md:flex-wrap max-md:px-4 max-md:py-4">
              {Icon && (
                <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-foreground">
                  <Icon size={18} />
                </div>
              )}
              <div className="min-w-0 flex-1 max-md:contents">
                <p className="flex items-center gap-1 text-[11px] text-muted-foreground max-md:min-w-0 max-md:flex-1 max-md:self-center">
                  {!overModal && <RecordBackButton className="mr-1.5 max-md:hidden" />}
                  <Button variant="link" size="xs" className="h-auto p-0 text-[11px] text-muted-foreground" onClick={onClose}>
                    {crumb}
                  </Button>
                  <ChevronRight size={11} />
                  <span className={who.monoRef === false ? undefined : "font-mono"}>{who.ref}</span>
                </p>
                {/* On a phone the arrows and Close keep the top row; the title drops full width beneath it. */}
                <div className="max-md:order-last max-md:basis-full">
                  <div className="mt-0.5 flex items-center gap-2">
                    <DrawerTitle className="min-w-0 break-words line-clamp-2 text-base font-bold max-md:line-clamp-none">{who.title}</DrawerTitle>
                    {who.badge}
                  </div>
                  {who.subtitle && <DrawerDescription className="mt-0.5 text-xs">{who.subtitle}</DrawerDescription>}
                </div>
              </div>
              {stepping && (
                <>
                  <span className="hidden pt-1.5 font-mono text-[11px] text-muted-foreground sm:inline">
                    {index + 1} / {total}
                  </span>
                  <Button variant="outline" size="icon-sm" disabled={index <= 0} onClick={() => onStep(-1)} aria-label="Previous record (K)">
                    <ChevronLeft size={14} />
                  </Button>
                  <Button variant="outline" size="icon-sm" disabled={index >= total - 1} onClick={() => onStep(1)} aria-label="Next record (J)">
                    <ChevronRight size={14} />
                  </Button>
                </>
              )}
              {headerActions?.(current)}
              {onOpenFull && (
                <Button variant="ghost" size="icon-sm" className={openFullOnPhone ? undefined : "max-md:hidden"} onClick={() => onOpenFull(current)} aria-label={openFullLabel} title={openFullLabel}>
                  <Maximize2 size={14} />
                </Button>
              )}
              <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close">
                <X size={16} />
              </Button>
            </div>
            {children(current)}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

/** The scrolling middle of a slide-over. */
export function SlideOverBody({ children }) {
  return <div className="min-h-0 flex-1 space-y-7 overflow-y-auto px-6 py-5">{children}</div>;
}

/** The decision, pinned to the bottom of a slide-over. */
export function SlideOverFooter({ children }) {
  // In the laptop band and on phones the footer stays short (#980): the quick-reply chips
  // (NotePresets) wrap onto as many rows as they need, and the note box starts one line
  // tall and grows when focused.
  return (
    <div
      className={
        "space-y-3 border-t border-border bg-muted/30 px-6 py-4 max-md:space-y-2 max-md:px-4 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] laptop:space-y-2 laptop:py-3 " +
        "max-md:[&_textarea:not(:focus)]:!h-9 max-md:[&_textarea:not(:focus)]:!min-h-0 laptop:[&_textarea:not(:focus)]:!h-9 laptop:[&_textarea:not(:focus)]:!min-h-0 " +
        "[&_textarea]:transition-[height]"
      }
    >
      {children}
    </div>
  );
}
