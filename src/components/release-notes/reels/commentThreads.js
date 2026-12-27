/**
 * Comments (oldest first) as threads: newest thread first, replies oldest first. A removed comment
 * shows only while it still holds a thread together.
 */
export function threadsOf(comments = []) {
  const replies = new Map()
  for (const comment of comments) {
    if (!comment.parent_id || comment.removed_at) continue
    replies.set(comment.parent_id, [...(replies.get(comment.parent_id) ?? []), comment])
  }
  return comments
    .filter((c) => !c.parent_id && (!c.removed_at || replies.has(c.id)))
    .map((comment) => ({ comment, replies: replies.get(comment.id) ?? [] }))
    .reverse()
}
