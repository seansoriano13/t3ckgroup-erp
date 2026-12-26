/** What this browser remembers about release reels. Storage can be off or full, so nothing here may throw. */
const read = (key) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key, value) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Only a convenience is lost.
  }
}

const watchedKey = (userId) => `release_reels_watched_${userId}`
export const getWatched = (userId) => new Set((read(watchedKey(userId)) ?? "").split(",").filter(Boolean))
export const setWatched = (userId, ids) => write(watchedKey(userId), [...ids].join(","))

const SOUND = "release_reels_sound"
export const getSoundOn = () => read(SOUND) === "on"
export const setSoundOn = (on) => write(SOUND, on ? "on" : "off")
