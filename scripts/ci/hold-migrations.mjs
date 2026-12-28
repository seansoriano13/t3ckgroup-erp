#!/usr/bin/env node
// Moves the migrations named in supabase/held-from-prod.list out of the way, so that nothing after this
// step can list, check or run them. Run in CI only, before anything touches production or a copy of it.
//
//   node scripts/ci/hold-migrations.mjs <folder to move them to> [folder to look in ...]
//
// Looks in supabase/migrations unless told otherwise. A name with no file stops the job: a typing
// mistake there would let the real file run.
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs"
import { join } from "node:path"

const LIST = "supabase/held-from-prod.list"
const [to, ...given] = process.argv.slice(2)
const folders = given.length ? given : ["supabase/migrations"]
if (!to) {
  console.error("Usage: node scripts/ci/hold-migrations.mjs <folder to move them to> [folder to look in ...]")
  process.exit(1)
}

const held = readFileSync(LIST, "utf8")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))

const found = held.map((file) => [file, folders.map((folder) => join(folder, file)).find((path) => existsSync(path))])
const missing = found.filter(([, path]) => !path).map(([file]) => file)
if (missing.length) {
  console.error(`::error::${LIST} names files that are not in ${folders.join(" or ")}: ${missing.join(", ")}`)
  process.exit(1)
}

mkdirSync(to, { recursive: true })
for (const [file, path] of found) {
  // A plain rename: both folders are on the runner's one disk.
  renameSync(path, join(to, file))
  console.log(`Held back: ${file}`)
}
console.log(`${held.length} held back from production.`)
