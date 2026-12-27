/** Help tutorials (`help-…`) play in the same viewer as release reels, and live on the Help page. */
export const isTutorial = (id) => String(id).startsWith("help-")

/** The page a reel or a tutorial opens on, and the comment on it when there is one. */
export const reelPath = (id, comment) =>
  `${isTutorial(id) ? "/help?watch=" : "/release-notes?reel="}${encodeURIComponent(id)}${comment ? `&comment=${encodeURIComponent(comment)}` : ""}`
