import SidePanel from "@/components/ui/SidePanel";
import { cn } from "@/lib/utils";
import { useIsPhone } from "@/hooks/useScreenBand";

/**
 * A record's body and its "Your move" rail (#989). The rail is a SidePanel: a right
 * column from 1440px wide on a tall screen; a "Your move" button above the body on a
 * smaller laptop; and on a phone a sticky bottom bar ("Your move · <what is next>")
 * that opens the card in a bottom sheet, so the next action is on the first screen.
 *
 * `status` is the one line saying what is next (shown in the phone bar). `children` is
 * the body; `rail` is the card.
 *
 * `editing`: a section is in edit mode. On a phone the sticky bar is then left out, so the
 * section's own edit bar (Save all, Done, Next empty) is on top and tappable (#1376); it
 * comes back when editing ends. Wider screens are unchanged.
 *
 * `narrow="inline"`: the record's own width decides, not the screen's. When the body has room
 * (54rem: a 25rem rail, the gap and about 27rem of body) the rail sits on the right; with less,
 * the card is a block above the body (at most 42rem wide), with no button and no phone bar.
 * For a window whose width the screen does not tell (the task window, where the chat panel
 * takes part of it) and that has its own footer pinned at the bottom, which the phone bar would
 * cover. With no `rail` it draws just the body, in the same place, so the body is not rebuilt
 * when the card arrives.
 */
export default function RecordWithRail({
  status,
  rail,
  children,
  className,
  mine = true,
  editing = false,
  narrow = "drawer",
}) {
  const phone = useIsPhone();
  if (narrow === "inline") {
    return (
      <div className={cn("@container/record min-w-0", className)}>
        <div className={cn("flex min-w-0 flex-col gap-4", rail && "@[54rem]/record:flex-row @[54rem]/record:gap-8")}>
          <div className="min-w-0 flex-1 space-y-6">{children}</div>
          {rail && (
            // Above the body the card keeps a readable width (42rem) rather than spanning the window.
            <div className="order-first min-w-0 max-w-2xl @[54rem]/record:sticky @[54rem]/record:top-2 @[54rem]/record:order-last @[54rem]/record:w-[25rem] @[54rem]/record:shrink-0 @[54rem]/record:self-start">
              {rail}
            </div>
          )}
        </div>
      </div>
    );
  }
  const hidePhoneMoveBar = phone && editing;
  // "Next move" when the viewer is not one of the people the move is named for.
  const word = mine ? "Your move" : "Next move";
  const label = phone && status ? `${word} · ${status}` : word;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-4 min-[1440px]:flex-row min-[1440px]:gap-8",
        !hidePhoneMoveBar && "max-md:pb-16",
        className,
      )}
    >
      <div className="min-w-0 flex-1 space-y-6">{children}</div>
      {!hidePhoneMoveBar && (
        <div className="order-first min-[1440px]:sticky min-[1440px]:top-2 min-[1440px]:order-last min-[1440px]:self-start">
          <SidePanel
            label={label}
            trigger="sticky"
            width="25rem"
            inlineFrom={1440}
            layer="record-drawer"
          >
            {rail}
          </SidePanel>
        </div>
      )}
    </div>
  );
}
