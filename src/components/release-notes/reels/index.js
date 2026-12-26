import facilitiesReport from "./facilities-report/reel"
import holidaysInLeave from "./holidays-in-leave/reel"
import needsMeToday from "./needs-me-today/reel"

/**
 * The release reels on the Release Notes page, in the order they are watched. Each lives in its own
 * folder (docs/release-reels.md). To retire one, delete its line here and its folder.
 *
 * A reel with `draft: true` shows only when the app runs on a developer's own computer, so one that
 * is still being reviewed never reaches staff.
 */
const ALL_REELS = [holidaysInLeave, facilitiesReport, needsMeToday]

export const visibleReels = (reels, isDev) => reels.filter((reel) => isDev || !reel.draft)

export const REELS = visibleReels(ALL_REELS, import.meta.env.DEV)
