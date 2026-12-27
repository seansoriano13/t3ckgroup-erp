#!/usr/bin/env node
/**
 * Makes the help tutorials of one module from its file in scripts/help-tutorials/modules (docs/help-tutorials.md).
 *
 *   node --env-file=.env.local scripts/help-tutorials/build.mjs tasks                       # everything
 *   node --env-file=.env.local scripts/help-tutorials/build.mjs tasks help-log-a-task       # one tutorial
 *   node scripts/help-tutorials/build.mjs tasks --words                                     # words, voice and cover, no recording
 *
 * A module may be split over files: tasks.mjs, tasks.more.mjs. Each is built by its own name.
 * Writes script.json, recording.json, voice.mp3 and cover.webp in src/components/help/tutorials/<id>/.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { db } from "../release-reels/cast.mjs"
import { TUTORIALS_DIR, openRecorder } from "../release-reels/recorder.mjs"
import { look } from "./look.mjs"
import { speakAll } from "../release-reels/voice.mjs"

const args = process.argv.slice(2)
const [name, ...only] = args.filter((a) => !a.startsWith("--"))
const wordsOnly = args.includes("--words")
const { default: module } = await import(`./modules/${name}.mjs`)
const chosen = Object.entries(module.tutorials).filter(([id]) => only.length === 0 || only.includes(id))
if (chosen.length === 0) throw new Error(`No such tutorial in ${name}: ${only.join(", ")}`)

// The words, with the voice kept where a tutorial says the same as before
const fileOf = (id) => join(TUTORIALS_DIR, id, "script.json")
const said = (script) => JSON.stringify(script.lines.map(({ text, pause }) => [text, pause ?? 0.8]))
const toSpeak = {}
for (const [id, tutorial] of chosen) {
  // eslint-disable-next-line no-unused-vars
  const { record, lines, ...about } = tutorial
  const before = existsSync(fileOf(id)) && JSON.parse(readFileSync(fileOf(id), "utf8"))
  const same = before && existsSync(join(TUTORIALS_DIR, id, "voice.mp3")) && said(before) === said({ lines })
  mkdirSync(join(TUTORIALS_DIR, id), { recursive: true })
  const script = { module: name.split(".")[0], ...about, end: before?.end, lines: lines.map((line, i) => (same ? { ...line, pause: line.pause ?? 0.8, at: before.lines[i].at, dur: before.lines[i].dur } : line)) }
  if (!same) toSpeak[id] = script
  writeFileSync(fileOf(id), `${JSON.stringify(script, null, 2)}\n`)
}
for (const [id, script] of Object.entries(speakAll(toSpeak, TUTORIALS_DIR))) {
  writeFileSync(fileOf(id), `${JSON.stringify(script, null, 2)}\n`)
  console.log(`${id}: ${script.end} seconds`)
}

// The screens
if (!wordsOnly) {
  const rec = await openRecorder(process.env.ERP_URL ? { url: process.env.ERP_URL } : {})
  try {
    await module.seed?.({ db })
    for (const [id, { record }] of chosen) {
      const pages = []
      const open = async (who, path, ready) => {
        const page = who ? await rec.signIn(who) : await rec.visitor()
        pages.push(page)
        await page.goto(rec.url + path)
        if (ready) await page.getByText(ready).first().waitFor({ timeout: 20_000 })
        await page.waitForTimeout(900)
        return page
      }
      try {
        await record({ open, shot: rec.shot, db, url: rec.url })
        await rec.save(id, { more: true })
      } catch (error) {
        console.error(`${id} FAILED: ${error.message}`)
        await pages.at(-1)?.screenshot({ path: `/tmp/${id}-failed.png` }).catch(() => {})
        process.exitCode = 1
        rec.forget()
      }
      for (const page of pages) await page.context().close()
    }
  } finally {
    await rec.close()
  }
}

// The covers: what it shows at the end of its second line, or of the line `cover` names
const drawn = chosen.map(([id]) => id).filter((id) => existsSync(join(TUTORIALS_DIR, id, "recording.json")))
if (await look(drawn, "cover")) process.exitCode = 1
