#!/usr/bin/env node
/**
 * Speaks a reel's lines and times its captions.
 *
 *   node scripts/release-reels/voice.mjs <reel id>            # voice.mp3, and `at`, `dur` and `end` in script.json
 *   node scripts/release-reels/voice.mjs <reel id> --no-voice # times only, by the length of each line
 *
 * Write the words in reels/<id>/script.json first, as { "lines": [{ "text": "...", "pause": 0.8 }] };
 * `pause` is the quiet after a line, so the eye can catch up. Setting up the voice: docs/release-reels.md.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { REELS_DIR } from "./recorder.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const HOME = process.env.REEL_VOICE_HOME ?? join(homedir(), ".erp-reel-voice")
const LEAD_IN = 0.35

/** Letters are said one by one; the caption keeps them as written. */
export const asSpoken = (text) => text.replace(/\b(ERP|HR|IT|PO|PR|SOR|PDI)\b\.?/g, (word) => `${[...word.replace(".", "")].join(".")}.`)

/** About how long a line takes to say, when nobody says it. */
export const guessSeconds = (text) => +(0.4 + text.replace(/\W/g, "").length * 0.062 + (text.match(/[.,?!:]/g)?.length ?? 0) * 0.16).toFixed(3)

export function timed(lines, seconds) {
  let at = LEAD_IN
  const out = lines.map(({ text, pause = 0.8 }, i) => {
    const line = { text, pause, at: +at.toFixed(3), dur: seconds[i] }
    at += seconds[i] + pause
    return line
  })
  return { end: +at.toFixed(2), lines: out }
}

function speak(lines, folder) {
  const python = [join(HOME, "venv/bin/python"), join(HOME, "venv/Scripts/python.exe")].find(existsSync)
  if (!python || !existsSync(join(HOME, "kokoro-v1.0.onnx"))) throw new Error(`The voice is not set up in ${HOME}. See docs/release-reels.md, or use --no-voice.`)
  const work = mkdtempSync(join(tmpdir(), "reel-voice-"))
  try {
    writeFileSync(join(work, "words.json"), JSON.stringify(Object.fromEntries(lines.map((l, i) => [i, asSpoken(l.text)]))))
    const said = JSON.parse(execFileSync(python, [join(here, "voice.py"), join(work, "words.json"), work, HOME], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim().split("\n").at(-1))
    const script = timed(lines, lines.map((_, i) => said[i]))
    const parts = script.lines.map((l, i) => `[${i}]adelay=${Math.round(l.at * 1000)}:all=1[a${i}]`).join(";")
    const mix = `${parts};${lines.map((_, i) => `[a${i}]`).join("")}amix=inputs=${lines.length}:normalize=0,apad=whole_dur=${script.end},loudnorm=I=-16:TP=-1.5,aresample=44100[out]`
    execFileSync("ffmpeg", ["-y", "-v", "error", ...lines.flatMap((_, i) => ["-i", join(work, `${i}.wav`)]), "-filter_complex", mix, "-map", "[out]", "-ac", "1", "-b:a", "56k", join(folder, "voice.mp3")])
    return script
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const id = process.argv[2]
  const folder = join(REELS_DIR, id ?? "")
  const file = join(folder, "script.json")
  if (!id || !existsSync(file)) {
    console.error("Usage: node scripts/release-reels/voice.mjs <reel id> [--no-voice]   (needs reels/<reel id>/script.json)")
    process.exit(1)
  }
  const { lines } = JSON.parse(readFileSync(file, "utf8"))
  const script = process.argv.includes("--no-voice") ? timed(lines, lines.map((l) => guessSeconds(l.text))) : speak(lines, folder)
  writeFileSync(file, `${JSON.stringify(script, null, 2)}\n`)
  console.log(`${id}: ${script.end} seconds`)
}
