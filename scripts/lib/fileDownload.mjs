/**
 * Fetches one uploaded file, GET only. A download counts only when it is whole: status 200 and the size the
 * source states. The errors carry a short reason, never the link or the name.
 */
import { SafeError } from "./backupSettings.mjs"

export class DownloadError extends SafeError {
  constructor(reason) {
    super(`A file could not be downloaded (${reason}).`)
    this.reason = reason
  }
}

/** The project's address, from a pooler user (`postgres.<ref>`) or a direct host (`db.<ref>.supabase.co`). */
export function projectUrl(env) {
  if (env.PROD_SUPABASE_URL?.trim()) return env.PROD_SUPABASE_URL.trim().replace(/\/+$/, "")
  const { username, hostname } = new URL(env.PROD_DB_URL)
  const ref = /^postgres\.([a-z0-9]+)$/.exec(username)?.[1] ?? /^db\.([a-z0-9]+)\.supabase\.co$/.exec(hostname)?.[1]
  if (!ref) throw new SafeError("Cannot tell the project's address from PROD_DB_URL: set PROD_SUPABASE_URL.")
  return `https://${ref}.supabase.co`
}

export function createDownloader({ supabaseUrl, serviceKey, fetchImpl = fetch, retryDelayMs = 1000, timeoutMs = 10 * 60 * 1000 }) {
  return async function download(file) {
    const supabase = file.source === "supabase"
    const url = supabase
      ? `${supabaseUrl}/storage/v1/object/authenticated/${[file.bucket, ...file.path.split("/")].map(encodeURIComponent).join("/")}`
      : file.url
    // The key goes to Supabase only.
    const headers = { "accept-encoding": "identity", ...(supabase && { apikey: serviceKey, authorization: `Bearer ${serviceKey}` }) }

    let reason = "no answer"
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
        if (response.status === 200) {
          const bytes = Buffer.from(await response.arrayBuffer())
          const length = response.headers.get("content-encoding") ? null : response.headers.get("content-length")
          const expected = file.size ?? (length === null ? null : Number(length))
          if (expected === null || bytes.length === expected) {
            return { bytes, type: file.type ?? response.headers.get("content-type") }
          }
          reason = "wrong size"
        } else {
          await response.body?.cancel()
          reason = `HTTP ${response.status}`
          if (response.status < 500 && response.status !== 429) break
        }
      } catch {
        reason = "no answer"
      }
      if (attempt < 3) await new Promise((done) => setTimeout(done, retryDelayMs * attempt))
    }
    throw new DownloadError(reason)
  }
}
