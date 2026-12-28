#!/usr/bin/env node
/**
 * Draws tutorials without opening the ERP: their covers, and sheets of pictures to check them by.
 *
 *   node scripts/help-tutorials/look.mjs help-log-a-task help-sign-in   # .scratch/help/<id>.png, two pictures a line
 *   node scripts/help-tutorials/look.mjs tasks --covers                 # cover.webp for a whole module
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"
import { TUTORIALS_DIR, launch } from "../release-reels/recorder.mjs"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const scriptOf = (id) => JSON.parse(readFileSync(join(TUTORIALS_DIR, id, "script.json"), "utf8"))
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" })

/** Draws `what` ("cover" or "sheet") for each id. Problems a tutorial reports are printed, and counted. */
export async function look(ids, what) {
  const server = await createServer({ root, configFile: false, logLevel: "error", server: { port: 0, host: "127.0.0.1" }, resolve: { alias: { "@": join(root, "src") } }, cacheDir: join(tmpdir(), "erp-reel-preview") })
  await server.listen()
  const browser = await launch()
  const work = mkdtempSync(join(tmpdir(), "help-look-"))
  const out = join(root, ".scratch/help")
  mkdirSync(out, { recursive: true })
  let problems = 0
  const context = await browser.newContext({ viewport: { width: 450, height: 800 }, deviceScaleFactor: what === "sheet" ? 0.62 : 1 })
  const one = async (id) => {
    const page = await context.newPage()
    const complain = (words) => {
      problems += 1
      console.error(`${id}: ${words}`)
    }
    page.on("console", (message) => /warn|error/.test(message.type()) && !/font|Failed to load resource/i.test(message.text()) && complain(message.text()))
    page.on("pageerror", (error) => complain(error.message))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/release-reels/preview.html?reel=${id}`)
    await page.waitForFunction(() => window.end, null, { timeout: 30_000 })
    const { lines, cover } = scriptOf(id)
    if (what === "cover") {
      const { at, dur } = lines[cover ?? 1]
      await page.evaluate((t) => {
        window.bare(true)
        window.draw(t)
        document.querySelector("#host").shadowRoot.querySelector(".caption").style.visibility = "hidden"
      }, at + dur * 0.85)
      await page.screenshot({ path: join(work, `${id}.png`) })
      ffmpeg("-i", join(work, `${id}.png`), "-vf", "scale=300:-1", "-q:v", "78", join(TUTORIALS_DIR, id, "cover.webp"))
    } else {
      const times = lines.flatMap(({ at, dur }) => (dur > 3.2 ? [0.3, 0.65, 1] : [0.4, 1]).map((part) => at + dur * part + 0.05))
      for (const [i, t] of times.entries()) {
        await page.evaluate((s) => window.draw(s), t)
        await page.screenshot({ path: join(work, `${id}-${String(i).padStart(2, "0")}.png`) })
      }
      ffmpeg("-i", join(work, `${id}-%02d.png`), "-vf", `tile=9x${Math.ceil(times.length / 9)}:padding=5:color=white`, "-frames:v", "1", join(out, `${id}.png`))
    }
    await page.close()
  }
  const left = [...ids]
  try {
    const run = async () => {
      for (let id = left.shift(); id; id = left.shift()) await one(id)
    }
    if (left.length) await one(left.shift()) // alone, so it warms the server for the rest
    // A cover is one still picture, and a page behind another may never draw it, so covers go one by one
    await Promise.all(what === "cover" ? [run()] : [run(), run(), run()])
  } finally {
    await browser.close()
    await server.close()
    rmSync(work, { recursive: true, force: true })
  }
  return problems
}

export const idsOf = (names) => {
  const all = readdirSync(TUTORIALS_DIR).filter((id) => existsSync(join(TUTORIALS_DIR, id, "recording.json")))
  return names.length ? all.filter((id) => names.includes(id) || names.includes(scriptOf(id).module)) : all
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const ids = idsOf(args.filter((a) => !a.startsWith("--")))
  const problems = await look(ids, args.includes("--covers") ? "cover" : "sheet")
  console.log(`${ids.length} drawn, ${problems} problems`)
  process.exit(problems ? 1 : 0)
}
