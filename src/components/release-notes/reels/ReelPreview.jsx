import { useEffect, useRef } from "react"
import { Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Image } from "@/components/ui/image"
import { useMediaQuery } from "@/hooks/useMediaQuery"
import { cn } from "@/lib/utils"
import { previewEnd } from "./captions"
import { useStage } from "./useStage"

/**
 * The start of a reel, playing by itself without sound: what makes someone want the rest. It stops
 * partway, and `onWatch(seconds)` carries on from the moment on show. Someone who asked their device
 * for less motion sees the cover.
 */
export default function ReelPreview({ ref, reel, onWatch, className }) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)")
  const { box, host, stage, status } = useStage(reel, !still)
  const button = useRef(null)
  const stop = previewEnd(reel.script)

  useEffect(() => {
    if (status !== "ready") return undefined
    let last = performance.now()
    let frame
    let time = 0
    const step = (now) => {
      if (!document.hidden) time = Math.min(stop, time + Math.min(0.1, (now - last) / 1000))
      last = now
      ref.current = time
      stage.current?.draw(time)
      button.current?.style.setProperty("--done", `${(time / reel.script.end) * 100}%`)
      if (time < stop) frame = requestAnimationFrame(step)
      else button.current?.setAttribute("data-stopped", "true")
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [status, stage, stop, ref, reel])

  return (
    <Button
      ref={button}
      type="button"
      variant="ghost"
      onClick={onWatch}
      aria-label={`Watch: ${reel.title}`}
      className={cn("group/preview relative block h-auto overflow-hidden rounded-none p-0 active:translate-y-0", className)}
      style={{ background: reel.bg }}
    >
      <span ref={box} className="absolute inset-0 block">
        {status !== "ready" && <Image src={reel.cover} alt="" className="absolute inset-0 size-full object-cover object-top" />}
        <span ref={host} aria-hidden="true" className="absolute inset-0 block text-left select-none" />
      </span>
      <span className="absolute inset-0 grid place-items-center bg-black/0 transition-colors duration-300 group-data-stopped/preview:bg-black/55">
        <span
          className={cn(
            "grid size-16 place-items-center rounded-full bg-black/60 text-white opacity-0 transition-opacity duration-300 group-hover/preview:opacity-100 group-data-stopped/preview:opacity-100",
            still && "opacity-100",
          )}
        >
          <Play className="size-7 translate-x-0.5 fill-current" aria-hidden="true" />
        </span>
      </span>
      <span className="absolute inset-x-0 bottom-0 block h-1 bg-white/35">
        <span className="block h-full w-(--done) bg-white" />
      </span>
    </Button>
  )
}
