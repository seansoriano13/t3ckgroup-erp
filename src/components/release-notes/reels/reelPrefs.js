/** What this browser remembers about release reels. Storage can be off or full, so nothing here may throw. */
const SOUND = "release_reels_sound"
export const getSoundOn = () => {
  try {
    return localStorage.getItem(SOUND) === "on"
  } catch {
    return false
  }
}
export const setSoundOn = (on) => {
  try {
    localStorage.setItem(SOUND, on ? "on" : "off")
  } catch {
    // Only a convenience is lost.
  }
}
