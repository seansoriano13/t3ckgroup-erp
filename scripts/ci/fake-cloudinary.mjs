/**
 * CI only: preloaded (`node --import`) into scripts/files-copy.mjs so links to res.cloudinary.com are answered
 * with made-up files instead of the network. A link containing `missing` is a 404. Each download is noted in
 * FAKE_LOG; FAKE_KILL_AFTER kills the process outright after that many, to interrupt a run.
 */
import { appendFileSync } from "node:fs"

const real = globalThis.fetch
let served = 0
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url ?? String(input)
  if (!url.startsWith("https://res.cloudinary.com/")) return real(input, init)
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${url}\n`)
  if (url.includes("missing")) return new Response("not found", { status: 404 })
  if (process.env.FAKE_KILL_AFTER && ++served > Number(process.env.FAKE_KILL_AFTER)) process.kill(process.pid, "SIGKILL")
  const body = Buffer.from(`made-up bytes of ${url}`)
  return new Response(body, { headers: { "content-length": String(body.length), "content-type": "image/jpeg" } })
}
