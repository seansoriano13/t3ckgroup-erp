import { useRef } from "react"
import { Button } from "@/components/ui/button"
import ReelPreview from "./ReelPreview"
import { useOffered } from "./useReleaseReels"

const secondsOf = (reel) => Math.round(reel.script.end)

/**
 * What's New when the release has a reel: the reel is already playing, without sound, and one press
 * carries on from there. It is offered once per release; the Dashboard keeps a small card after that.
 */
export default function ReelInvite({ ref, reel, reels, onWatch, onLater, onRead, busy }) {
  const at = useRef(0)
  useOffered(reel.id, "whats_new")
  const watch = () => onWatch(at.current)
  const others = reels.length - 1

  return (
    <div ref={ref} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none sm:flex-row">
      <ReelPreview ref={at} reel={reel} onWatch={watch} className="min-h-0 w-full flex-1 sm:aspect-[9/16] sm:h-[min(38rem,calc(100dvh-6rem))] sm:w-auto sm:flex-none" />
      <div className="flex min-w-0 flex-col justify-center gap-5 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:flex-1 sm:p-8">
        <div className="space-y-2">
          <h2 className="text-xl font-semibold tracking-tight text-balance text-foreground sm:text-2xl">{reel.title}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {secondsOf(reel)} seconds, with captions.
            {others > 0 && ` ${others} more new ${others === 1 ? "reel" : "reels"} after it.`}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Button type="button" onClick={watch} disabled={busy} className="h-12 w-full rounded-lg text-base font-semibold">
            Watch the rest
          </Button>
          <div className="flex justify-between gap-2">
            <Button type="button" variant="ghost" onClick={onLater} disabled={busy} className="h-11 flex-1 text-muted-foreground">
              Later
            </Button>
            <Button type="button" variant="ghost" onClick={onRead} disabled={busy} className="h-11 flex-1 text-muted-foreground">
              Read instead
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
