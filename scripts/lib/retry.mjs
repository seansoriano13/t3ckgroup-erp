/**
 * Tries a request a few times, waiting longer after each failure.
 * @param attempt () => Promise<{ value } | { reason, final? }>; a throw counts as "no answer"
 * @returns {Promise<{ value } | { reason: string }>}
 */
export async function withRetries(times, delayMs, attempt) {
  let reason
  for (let tried = 1; tried <= times; tried++) {
    try {
      const result = await attempt()
      if ("value" in result) return result
      reason = result.reason
      if (result.final) break
    } catch {
      reason = "no answer"
    }
    if (tried < times) await new Promise((done) => setTimeout(done, delayMs * tried))
  }
  return { reason }
}
