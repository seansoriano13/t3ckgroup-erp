#!/usr/bin/env node
/**
 * Shows a reel without opening the ERP.
 *
 *   node scripts/release-reels/preview.mjs <reel id>              # .scratch/reels/<id>.mp4, to review
 *   node scripts/release-reels/preview.mjs <reel id> --sheet 1.5  # .scratch/reels/<id>.png, one picture every 1.5 seconds
 *   node scripts/release-reels/preview.mjs <reel id> --cover 8.3  # reels/<id>/cover.webp, from that second, without its caption
 *
 * The MP4 is only for the review. Staff never get it: the ERP draws the reel itself.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"
import { REELS_DIR, launch } from "./recorder.mjs"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const [id, mode, value] = process.argv.slice(2)
if (!id || !existsSync(join(REELS_DIR, id, "reel.js"))) {
  console.error("Usage: node scripts/release-reels/preview.mjs <reel id> [--sheet seconds | --cover seconds]")
  process.exit(1)
}
const FPS = 25
const SIZE = { width: 450, height: 800 }
const out = join(root, ".scratch/reels")
mkdirSync(out, { recursive: true })
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" })

// Its own small server: no app, no sign-in, nothing to start by hand.
const server = await createServer({ root, configFile: false, logLevel: "error", server: { port: 0, host: "127.0.0.1" }, resolve: { alias: { "@": join(root, "src") } }, cacheDir: join(tmpdir(), "erp-reel-preview") })
await server.listen()
const address = `http://127.0.0.1:${server.httpServer.address().port}/scripts/release-reels/preview.html?reel=${id}`
const work = mkdtempSync(join(tmpdir(), "reel-preview-"))
const browser = await launch()
const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: mode === "--sheet" ? 0.6 : 1.6 })

async function openReel() {
  const page = await context.newPage()
  page.on("console", (message) => message.type() !== "debug" && console.log(message.text()))
  page.on("pageerror", (error) => console.error(error.message))
  await page.goto(address)
  await page.waitForFunction(() => window.end, null, { timeout: 30_000 })
  return page
}
const frame = (n) => join(work, `${String(n).padStart(5, "0")}.jpg`)
async function shoot(times, pages) {
  const reels = await Promise.all(Array.from({ length: pages }, openReel))
  await Promise.all(
    reels.map(async (page, p) => {
      for (let i = p; i < times.length; i += pages) {
        await page.evaluate((t) => window.draw(t), times[i])
        await page.screenshot({ path: frame(i), type: "jpeg", quality: 92 })
      }
    }),
  )
}

try {
  const page = await openReel()
  const end = await page.evaluate(() => window.end)
  if (mode === "--cover") {
    await page.evaluate((t) => {
      window.bare(true)
      window.draw(t)
      document.querySelector("#host").shadowRoot.querySelector(".caption").style.visibility = "hidden"
    }, Number(value))
    await page.screenshot({ path: join(work, "cover.png") })
    ffmpeg("-i", join(work, "cover.png"), "-vf", "scale=452:-1", "-q:v", "82", join(REELS_DIR, id, "cover.webp"))
    console.log(`Cover saved: ${join(REELS_DIR, id, "cover.webp")}`)
  } else if (mode === "--sheet") {
    const every = Number(value) || 1.5
    const times = Array.from({ length: Math.ceil(end / every) }, (_, i) => +(i * every + 0.1).toFixed(2))
    await shoot(times, 2)
    ffmpeg("-i", join(work, "%05d.jpg"), "-vf", `tile=10x${Math.ceil(times.length / 10)}:padding=6:color=white`, "-frames:v", "1", join(out, `${id}.png`))
    console.log(`Pictures saved: ${join(out, `${id}.png`)}`)
  } else {
    await shoot(Array.from({ length: Math.round(end * FPS) }, (_, i) => i / FPS), 4)
    const voice = join(REELS_DIR, id, "voice.mp3")
    const sound = existsSync(voice) ? ["-i", voice, "-c:a", "aac", "-b:a", "96k"] : []
    ffmpeg("-framerate", String(FPS), "-i", join(work, "%05d.jpg"), ...sound, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", join(out, `${id}.mp4`))
    console.log(`Video saved: ${join(out, `${id}.mp4`)}`)
  }
} finally {
  await browser.close()
  await server.close()
  rmSync(work, { recursive: true, force: true })
}
