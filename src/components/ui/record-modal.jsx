import { useCallback, useRef } from "react";
import { DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

// One size for every record that carries a Chat: 16px inset, 1400px max width,
// overflow-clip (hidden can still be scrolled by focus, which slid the content sideways), rounded, dimmed backdrop (from Dialog). No size switcher.
export const RECORD_MODAL_CLASS =
  "!top-4 !left-1/2 !-translate-x-1/2 !translate-y-0 h-[calc(100vh-2rem)] supports-[height:1dvh]:h-[calc(100dvh-2rem)] max-h-none !w-[calc(100vw-2rem)] !max-w-[1400px] sm:!max-w-[1400px] gap-0 overflow-clip rounded-2xl p-0 shadow-2xl outline-none laptop:!top-2 laptop:h-[calc(100dvh-16px)] laptop:!w-[calc(100vw-16px)] max-md:!top-0 max-md:!left-0 max-md:!translate-x-0 max-md:!bottom-0 max-md:!h-auto max-md:!w-screen max-md:!max-w-none max-md:rounded-none";

/** `focusWindow` starts keyboard focus on the window itself rather than on its first button. */
export function RecordModalContent({ className, ref, focusWindow = false, ...props }) {
  const ownRef = useRef(null);
  const setRef = useCallback(
    (node) => {
      ownRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  return (
    <DialogContent
      windowKind="record"
      ref={setRef}
      {...(focusWindow && { initialFocus: ownRef })}
      className={cn(RECORD_MODAL_CLASS, className)}
      {...props}
    />
  );
}

// The record window's header icon buttons (Chat, Split screen, Copy link, Close): one size on
// both Task records, 32px, and 40px on phones so Close is an easy tap.
export const RECORD_HEADER_BUTTON = "size-8 rounded-lg max-sm:size-10";

// The record window's footer: one row at every width. Close (and Delete) on the left, the
// record's actions on the right.
export const RECORD_FOOTER_CLASS =
  "flex flex-row items-center justify-between gap-2 border-t border-border bg-card px-4 py-3 sm:px-5 shrink-0";
