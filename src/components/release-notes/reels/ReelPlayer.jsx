import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react"
import { useNavigate } from "react-router"
import toast from "react-hot-toast"
import { Link2, ListOrdered, MessageCircleQuestion, Play, Volume2, VolumeX } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldBox } from "@/components/ui/FieldBox"
import { Image } from "@/components/ui/image"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { copyCurrentLink } from "@/lib/copyCurrentLink"
import { bugReportService } from "@/services/bugReportService"
import { createStage } from "./stage"

const recordings = new Map()
function loadRecording(url) {
  if (!recordings.has(url)) {
    const loading = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`Could not load the reel (${response.status})`)
      return response.json()
    })
    // A failed load is forgotten, so opening the reel again tries again.
    loading.catch(() => recordings.delete(url))
    recordings.set(url, loading)
  }
  return recordings.get(url)
}

/** Builds the picture once the reel is near, so the next one is ready before it is scrolled to. */
function useStage(reel, near) {
  const box = useRef(null)
  const host = useRef(null)
  const stage = useRef(null)
  const [status, setStatus] = useState("loading")

  useEffect(() => {
    if (!near) return undefined
    let gone = false
    let resize
    loadRecording(reel.recording)
      .then((recording) => (gone ? null : createStage(host.current, reel, recording)))
      .then((made) => {
        if (!made) return
        if (gone) return made.destroy()
        stage.current = made
        const fit = () => made.fit(box.current.clientWidth, box.current.clientHeight)
        fit()
        if (typeof ResizeObserver !== "undefined") {
          resize = new ResizeObserver(fit)
          resize.observe(box.current)
        }
        setStatus("ready")
      })
      .catch((error) => {
        console.error(error)
        if (!gone) setStatus("failed")
      })
    return () => {
      gone = true
      resize?.disconnect()
      stage.current?.destroy()
      stage.current = null
      setStatus("loading")
    }
  }, [reel, near])

  return { box, host, stage, status }
}

function RailButton({ icon: Icon, label, onClick }) {
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className="group/rail grid h-auto w-16 justify-items-center gap-1 p-1 text-xs font-semibold text-white hover:bg-transparent hover:text-white md:text-[13px]"
    >
      <span className="grid size-10 place-items-center rounded-full transition-colors max-md:drop-shadow-md md:size-12 md:bg-white/15 md:group-hover/rail:bg-white/25">
        <Icon className="size-6" aria-hidden="true" />
      </span>
      {label}
    </Button>
  )
}

function Sheet({ title, onClose, children }) {
  return (
    <section
      aria-label={title}
      className="absolute inset-x-0 bottom-0 z-20 max-h-[75%] animate-content-in overflow-y-auto rounded-t-2xl bg-popover p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-popover-foreground"
    >
      <h3 className="mb-3 text-base font-semibold">{title}</h3>
      {children}
      <Button type="button" variant="outline" onClick={onClose} className="mt-3 h-11 w-full">
        Close
      </Button>
    </section>
  )
}

function AskForm({ reel, onSent }) {
  const [question, setQuestion] = useState("")
  const [sending, setSending] = useState(false)
  const send = async () => {
    setSending(true)
    try {
      await bugReportService.submit({
        description: `Question about the reel "${reel.title}":\n${question.trim()}`,
        pageUrl: `/release-notes?reel=${reel.id}`,
      })
      toast.success("Question sent. The answer will be in My reports.")
      onSent()
    } catch (error) {
      toast.error(error.message || "Could not send your question.")
      setSending(false)
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">IT reads it, and answers under Report a bug, My reports.</p>
      <FieldBox label="Your question" required bare>
        <Textarea rows={3} maxLength={1000} value={question} disabled={sending} onChange={(e) => setQuestion(e.target.value)} />
      </FieldBox>
      <Button type="button" onClick={send} disabled={sending || !question.trim()} className="h-11 w-full">
        {sending ? "Sending…" : "Send"}
      </Button>
    </div>
  )
}

/**
 * One reel in the feed: the portrait picture, the buttons beside it (over it on a phone), and the
 * clock that moves it. With sound on, the voice leads and the picture follows it.
 *
 * `voice` is shared by every reel (voice.js).
 */
export default function ReelPlayer({ ref, reel, active, near, soundOn, voice, onSound, onWatched, onNext, isLast }) {
  const navigate = useNavigate()
  const { end, lines } = reel.script
  const time = useRef(0)
  const bar = useRef(null)
  const wasPlaying = useRef(false)
  const [playing, setPlaying] = useState(true)
  const [ended, setEnded] = useState(false)
  const [closing, setClosing] = useState(false) // the last line: the button to the real page comes in
  const [sheet, setSheet] = useState(null)

  const drawBar = useCallback(() => {
    bar.current?.style.setProperty("--done", `${(time.current / end) * 100}%`)
    bar.current?.setAttribute("aria-valuenow", String(Math.round(time.current)))
    setClosing(time.current > lines.at(-1).at + 0.6)
  }, [end, lines])
  const { box, host, stage, status } = useStage(reel, near)
  useEffect(() => {
    if (status === "ready") stage.current?.draw(time.current, { jumped: true })
  }, [stage, status])

  const seek = (to) => {
    time.current = Math.max(0, Math.min(to, end))
    setEnded(false)
    stage.current?.draw(time.current, { jumped: true })
    drawBar()
    voice.seek(reel, time.current)
  }

  const running = active && playing && !ended && !sheet && status === "ready"

  // The voice
  useEffect(() => {
    if (!running || !soundOn) return undefined
    // Refused when the person has not pressed anything yet: the reel plays on without sound.
    voice.play(reel, time.current).then((allowed) => !allowed && onSound(false, { remember: false }))
    return () => voice.pause()
  }, [onSound, reel, running, soundOn, voice])

  // The clock
  useEffect(() => {
    if (!running) return undefined
    let last = performance.now()
    let frame
    const step = (now) => {
      if (!document.hidden) time.current += Math.min(0.1, (now - last) / 1000)
      last = now
      const spoken = soundOn ? voice.timeOf(reel) : null
      if (spoken !== null && Math.abs(spoken - time.current) > 0.12) time.current = spoken
      time.current = Math.min(time.current, end)
      stage.current?.draw(time.current)
      drawBar()
      if (time.current >= end) {
        setEnded(true)
        onWatched(reel.id)
        return
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [drawBar, end, onWatched, reel, running, soundOn, stage, voice])

  const toggle = () => setPlaying((p) => !p)
  useImperativeHandle(ref, () => ({ toggle, skip: (seconds) => seek(time.current + seconds) }))

  const dragTo = (event) => {
    const track = bar.current.getBoundingClientRect()
    seek(((event.clientX - track.left) / track.width) * end)
  }
  const again = () => {
    seek(0)
    setPlaying(true)
  }

  return (
    <div className="relative flex h-full items-center justify-center md:gap-4">
      <div
        ref={box}
        className="relative h-full w-full shrink-0 overflow-hidden bg-black md:aspect-[9/16] md:h-[calc(100dvh-2rem)] md:w-auto md:rounded-xl"
        style={{ background: reel.bg }}
        onClick={(event) => {
          if (event.target.closest("[data-control]")) return
          if (sheet) setSheet(null)
          else if (!ended) toggle()
        }}
      >
        <div ref={host} aria-hidden="true" className="pointer-events-none absolute inset-0 select-none" />
        <p className="sr-only">{lines.map((line) => line.text).join(" ")}</p>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-b from-transparent to-black/85" />

        {status !== "ready" && (
          <p role="status" className="absolute inset-x-6 top-1/3 text-center text-base font-semibold" style={{ color: reel.ink }}>
            {status === "failed" ? "This reel could not load. Close it and try again." : "Loading…"}
          </p>
        )}
        {status === "ready" && !playing && !ended && !sheet && (
          <span className="pointer-events-none absolute top-1/2 left-1/2 grid size-20 -translate-1/2 place-items-center rounded-full bg-black/60 text-white">
            <Play className="size-9 translate-x-0.5 fill-current" aria-hidden="true" />
          </span>
        )}

        <div className="absolute right-20 bottom-[calc(1.5rem+env(safe-area-inset-bottom))] left-4 text-white md:right-4">
          <div className="flex items-center gap-2.5 text-sm font-semibold">
            <span className="grid size-9 place-items-center rounded-full bg-white p-1.5">
              <Image src="/favicon.svg" alt="" className="size-full object-contain" />
            </span>
            ERP updates
            <span className="rounded-md border border-white/70 px-1.5 text-xs">{reel.draft ? "Draft" : "New"}</span>
          </div>
          <h2 className="mt-2 text-sm leading-snug font-medium text-pretty">{reel.title}</h2>
          <p className="text-xs text-white/85">{reel.who}</p>
          {closing && !ended && (
            <Button
              type="button"
              variant="secondary"
              data-control
              onClick={() => navigate(reel.action.to)}
              className="mt-3 h-11 w-full animate-content-in bg-white text-sm font-semibold text-black hover:bg-white/90 hover:text-black"
            >
              {reel.action.label}
            </Button>
          )}
        </div>

        {ended && (
          <div className="absolute inset-0 grid place-content-center gap-3 bg-black/60" data-control>
            <Button type="button" onClick={again} className="h-12 w-52 bg-white font-semibold text-black hover:bg-white/90">
              Watch again
            </Button>
            <Button type="button" onClick={onNext} className="h-12 w-52 bg-white/20 font-semibold text-white hover:bg-white/30">
              {isLast ? "Back to Release Notes" : "Next reel"}
            </Button>
            <Button
              type="button"
              variant="link"
              onClick={() => navigate(reel.action.to)}
              className="h-10 font-semibold text-white"
            >
              {reel.action.label}
            </Button>
          </div>
        )}

        {reel.voice && (
          <Button
            type="button"
            variant="ghost"
            data-control
            onClick={() => onSound(!soundOn)}
            aria-pressed={soundOn}
            className="absolute top-[calc(0.5rem+env(safe-area-inset-top))] right-16 h-11 min-w-11 gap-2 rounded-full bg-black/60 px-3 font-semibold text-white hover:bg-black/75 hover:text-white md:top-3 md:right-3"
          >
            {soundOn ? <Volume2 className="size-5" aria-hidden="true" /> : <VolumeX className="size-5" aria-hidden="true" />}
            <span className={cn(soundOn && "sr-only")}>{soundOn ? "Sound is on" : "Tap for sound"}</span>
          </Button>
        )}

        <div
          ref={bar}
          role="slider"
          tabIndex={0}
          data-control
          aria-label="Position in the reel, in seconds"
          aria-valuemin={0}
          aria-valuemax={Math.round(end)}
          aria-valuenow={0}
          className="group/bar absolute inset-x-0 bottom-[env(safe-area-inset-bottom)] flex h-5 cursor-pointer touch-none items-end outline-none"
          onPointerDown={(event) => {
            wasPlaying.current = playing || ended
            setPlaying(false)
            event.currentTarget.setPointerCapture?.(event.pointerId)
            dragTo(event)
          }}
          onPointerMove={(event) => event.buttons && dragTo(event)}
          onPointerUp={() => setPlaying(wasPlaying.current)}
          onPointerCancel={() => setPlaying(wasPlaying.current)}
        >
          <span className="block h-1 w-full bg-white/35 transition-[height] group-hover/bar:h-2 group-focus-visible/bar:h-2">
            <span className="block h-full w-(--done) bg-white" />
          </span>
        </div>

        {sheet === "steps" && (
          <div data-control>
            <Sheet title="The steps" onClose={() => setSheet(null)}>
              <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed">
                {reel.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </Sheet>
          </div>
        )}
        {sheet === "ask" && (
          <div data-control>
            <Sheet title="Ask about this change" onClose={() => setSheet(null)}>
              <AskForm reel={reel} onSent={() => setSheet(null)} />
            </Sheet>
          </div>
        )}
      </div>

      <div
        className={cn(
          "flex flex-col gap-3 max-md:absolute max-md:right-2 max-md:bottom-[calc(1.5rem+env(safe-area-inset-bottom))] md:self-end md:pb-8",
          (sheet || ended) && "max-md:hidden",
        )}
      >
        <RailButton icon={ListOrdered} label="Steps" onClick={() => setSheet("steps")} />
        <RailButton icon={MessageCircleQuestion} label="Ask" onClick={() => setSheet("ask")} />
        <RailButton icon={Link2} label="Copy link" onClick={copyCurrentLink} />
      </div>
    </div>
  )
}
