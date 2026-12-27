/**
 * The voice of the reels: one Audio element for all of them, because a phone lets a page play sound
 * only on an element the person has already started. Each call names its reel, and a call for a reel
 * that is not the one speaking does nothing.
 */
export function createVoice() {
  const audio = typeof Audio === "undefined" ? null : new Audio()
  let speaking = null
  return {
    /** Speaks from `seconds`. Resolves to false when the browser refuses because nothing was pressed yet. */
    async play(reel, seconds) {
      if (!audio || !reel.voice) return true
      if (speaking !== reel.id) {
        speaking = reel.id
        audio.src = reel.voice
      }
      audio.currentTime = seconds
      try {
        await audio.play()
        return true
      } catch (error) {
        return error?.name !== "NotAllowedError"
      }
    },
    pause: () => audio?.pause(),
    seek(reel, seconds) {
      if (audio && speaking === reel.id) audio.currentTime = seconds
    },
    /** Where the voice is, or null while it is not speaking this reel. */
    timeOf: (reel) => (audio && speaking === reel.id && !audio.paused && !audio.ended ? audio.currentTime : null),
  }
}
