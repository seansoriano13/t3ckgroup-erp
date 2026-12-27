import { releaseReelService } from "@/services/releaseReelService"

const TENTHS = 10
const SEND_EVERY = 10 // seconds of playing

/**
 * Remembers one view of a reel (which tenths really played, the sound, the end) and sends it a few
 * times while it plays, for the Reels tab. Under a second is a scroll past, not a view. A send that
 * fails is dropped: counting never gets in the way of watching.
 *
 * `startAt` is where the picture was when it was opened from What's New, which had already played it.
 */
export function createViewLog({ reel, source, startAt = 0, send = releaseReelService.recordView }) {
  const { end } = reel.script
  const view = { id: crypto.randomUUID(), reelId: reel.id, source, seconds: startAt, parts: 0, finished: false, sound: false, openedPage: false }
  const played = (at) => {
    view.parts |= 1 << Math.min(TENTHS - 1, Math.floor((at / end) * TENTHS))
  }
  for (let at = 0; at < startAt; at += 0.5) played(at)
  let sentAt = null
  let changed = false

  const flush = () => {
    if (!changed || view.seconds < 1) return
    changed = false
    sentAt = view.seconds
    Promise.resolve(send({ ...view })).catch(() => {})
  }
  return {
    /** `passed` seconds of playing, now at `at` seconds in the reel. */
    tick(passed, at, { sound }) {
      view.seconds += passed
      played(at)
      if (sound) view.sound = true
      changed = true
      if (view.seconds >= 1 && (sentAt === null || view.seconds - sentAt >= SEND_EVERY)) flush()
    },
    finish() {
      view.finished = true
      changed = true
      flush()
    },
    openPage() {
      view.openedPage = true
      changed = true
      flush()
    },
    flush,
  }
}
