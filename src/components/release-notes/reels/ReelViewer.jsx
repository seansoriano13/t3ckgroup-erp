import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState } from "react"
import { ChevronDown, ChevronUp, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import ReelPlayer from "./ReelPlayer"
import { getSoundOn, setSoundOn } from "./reelPrefs"
import { createVoice } from "./voice"

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
const ROUND = "size-11 rounded-full bg-white/15 text-white hover:bg-white/25 hover:text-white md:size-12"

/** Scrolls one reel at a time, and says which one is on show. */
function Feed({ ref, reels, index, onShown, renderReel }) {
  const feed = useRef(null)
  const slots = useRef([])
  useImperativeHandle(ref, () => ({
    element: feed.current,
    scrollTo: (to) => slots.current[to]?.scrollIntoView?.({ behavior: reducedMotion() ? "auto" : "smooth" }),
  }))

  // Open on the reel that was asked for, without scrolling past the others.
  const first = useRef(index)
  useLayoutEffect(() => {
    slots.current[first.current]?.scrollIntoView?.({ behavior: "instant" })
  }, [])

  const shown = useEffectEvent((id) => {
    if (id && id !== reels[index].id) onShown(id)
  })
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return undefined
    const seen = new IntersectionObserver((entries) => shown(entries.find((entry) => entry.isIntersecting)?.target.dataset.reel), {
      root: feed.current,
      threshold: 0.6,
    })
    slots.current.forEach((slot) => slot && seen.observe(slot))
    return () => seen.disconnect()
  }, [])

  return (
    <div ref={feed} tabIndex={-1} className="h-full snap-y snap-mandatory overflow-y-auto overscroll-contain outline-none [scrollbar-width:none]">
      {reels.map((reel, i) => (
        <div
          key={reel.id}
          ref={(el) => {
            slots.current[i] = el
          }}
          data-reel={reel.id}
          inert={i !== index}
          className="h-dvh snap-start snap-always"
        >
          {renderReel(reel, i)}
        </div>
      ))}
    </div>
  )
}

/**
 * The full-screen viewer of release reels: portrait on every screen, scrolled one reel at a time.
 * The reel on show is the page address's (`?reel=`), so Copy link and the phone's Back both work.
 */
export default function ReelViewer({ reels, reelId, onReel, onClose, onWatched }) {
  const index = Math.max(0, reels.findIndex((reel) => reel.id === reelId))
  const feed = useRef(null)
  const player = useRef(null)
  const [soundOn, setSound] = useState(getSoundOn)
  const [voice] = useState(createVoice)

  const onSound = useCallback((on, { remember = true } = {}) => {
    setSound(on)
    if (remember) setSoundOn(on)
  }, [])

  const go = (to) => {
    if (!reels[to]) return
    feed.current?.scrollTo(to)
    onReel(reels[to].id)
  }

  const onKeyDown = (event) => {
    if (event.target.closest("textarea,input")) return
    const onButton = event.key === " " && event.target.closest("button")
    const act = {
      ArrowDown: () => go(index + 1),
      ArrowUp: () => go(index - 1),
      ArrowRight: () => player.current?.skip(5),
      ArrowLeft: () => player.current?.skip(-5),
      m: () => onSound(!soundOn),
      " ": () => player.current?.toggle(),
    }[event.key]
    if (!act || onButton) return
    event.preventDefault()
    act()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        sheet={false}
        showCloseButton={false}
        onKeyDown={onKeyDown}
        initialFocus={() => feed.current?.element ?? true}
        className="inset-0 top-0 left-0 block h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none bg-neutral-900 p-0 text-white ring-0 supports-[height:1dvh]:max-h-none sm:max-w-none"
      >
        <Feed
          ref={feed}
          reels={reels}
          index={index}
          onShown={onReel}
          renderReel={(reel, i) => (
            <ReelPlayer
              ref={i === index ? player : undefined}
              reel={reel}
              active={i === index}
              near={Math.abs(i - index) <= 1}
              soundOn={soundOn}
              voice={voice}
              onSound={onSound}
              onWatched={onWatched}
              isLast={i === reels.length - 1}
              onNext={() => (i === reels.length - 1 ? onClose() : go(i + 1))}
            />
          )}
        />
        <div className="pointer-events-none absolute inset-x-3 top-[calc(0.5rem+env(safe-area-inset-top))] flex items-center gap-3 max-md:flex-row-reverse max-md:justify-between md:top-4 md:right-auto md:left-5">
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close" className={`pointer-events-auto ${ROUND} max-md:bg-black/60`}>
            <X className="size-5" />
          </Button>
          <DialogTitle className="text-lg font-bold text-white max-md:drop-shadow-md">Reels</DialogTitle>
        </div>
        <div className="absolute top-1/2 right-6 hidden -translate-y-1/2 flex-col gap-3 md:flex">
          <Button type="button" variant="ghost" size="icon" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous reel" className={ROUND}>
            <ChevronUp className="size-6" />
          </Button>
          <Button type="button" variant="ghost" size="icon" onClick={() => go(index + 1)} disabled={index === reels.length - 1} aria-label="Next reel" className={ROUND}>
            <ChevronDown className="size-6" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
