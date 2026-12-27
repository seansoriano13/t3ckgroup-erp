import { useNavigate } from "react-router"
import { Play, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Image } from "@/components/ui/image"
import { REELS } from "./index"
import { releaseReelService } from "@/services/releaseReelService"
import { useOffered, useReleaseReels } from "./useReleaseReels"

function Card({ reel, left, onWatch, onHide }) {
  useOffered(reel.id, "dashboard")
  return (
    <section aria-label="New reels" className="flex items-center gap-1 rounded-2xl border border-border bg-card pr-2 shadow-xs">
      <Button
        type="button"
        variant="ghost"
        onClick={onWatch}
        className="group/nudge h-auto min-w-0 flex-1 justify-start gap-3.5 rounded-2xl p-2.5 text-left font-normal whitespace-normal hover:bg-muted/60"
      >
        <span className="relative block h-16 w-11 shrink-0 overflow-hidden rounded-lg ring-2 ring-foreground/80 ring-offset-2 ring-offset-card" style={{ background: reel.bg }}>
          <Image src={reel.cover} alt="" className="size-full object-cover object-top" />
          <span className="absolute inset-0 grid place-items-center bg-black/30">
            <Play className="size-4 fill-white text-white transition-transform group-hover/nudge:scale-115" aria-hidden="true" />
          </span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-semibold text-pretty text-foreground">{reel.title}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {left > 1 ? `${left} new reels to watch` : "New reel to watch"}, {Math.round(reel.script.end)} seconds
          </span>
        </span>
      </Button>
      <Button type="button" onClick={onWatch} className="hidden h-10 shrink-0 px-5 font-semibold sm:inline-flex">
        Watch
      </Button>
      <Button type="button" variant="ghost" size="icon" onClick={onHide} aria-label="Hide these reels" className="size-11 shrink-0 text-muted-foreground">
        <X className="size-4" />
      </Button>
    </section>
  )
}

/**
 * On the Dashboard: the next reel this person has not finished, until they have watched them all or
 * press the X. One row, never a window.
 */
export default function ReelNudge({ reels = REELS }) {
  const navigate = useNavigate()
  const { ready, watched, hidden, putOff } = useReleaseReels()
  const left = ready ? reels.filter((reel) => !watched.has(reel.id) && !hidden.has(reel.id)) : []
  const [reel] = left
  if (!reel) return null
  return (
    <Card
      reel={reel}
      left={left.length}
      onHide={() => putOff(left.map((r) => r.id))}
      onWatch={() => {
        releaseReelService.recordOffer(reel.id, "dashboard", "watch").catch(() => {})
        navigate(`/release-notes?reel=${reel.id}`, { state: { reelFrom: { source: "dashboard" } } })
      }}
    />
  )
}
