/**
 * Copies uploaded files to the outside storage (#1834): each once, locked, under a key that says nothing.
 * `files/index.json.enc` is the locked list of what each key is and where the app uses it. It only grows,
 * and it is saved before anything is copied, so a run that stops half way leaves no file nobody can place.
 */
import { lockBytesAsync, sha256, unlockBytes } from "./backupLock.mjs"
import { SafeError } from "./backupSettings.mjs"

export const INDEX_KEY = "files/index.json.enc"
const SAVE_EVERY = 100

/** The index in storage. Never a fresh one while anything is already there: it could not be rebuilt. */
export async function openIndex({ store, passphrase, stored }) {
  if (!stored.has(INDEX_KEY)) {
    if (stored.size) throw new SafeError("Copied files are in storage but their index is missing. Nothing was changed.")
    return { version: 1, files: {} }
  }
  const locked = await store.get(INDEX_KEY)
  try {
    const index = JSON.parse(unlockBytes(locked, passphrase))
    if (index.version === 1 && index.files) return index
  } catch {
    // said below
  }
  throw new SafeError("The file index in storage cannot be opened: wrong password or damaged. Nothing was changed.")
}

/** Adds this run's files and places to the index; returns whether anything is new. */
export function addToIndex(index, files, today) {
  let changed = false
  for (const { key, source, size, type, places } of files) {
    let entry = index.files[key]
    if (!entry) {
      entry = index.files[key] = { source, size: size ?? null, type: type ?? null, added: today, places: [] }
      changed = true
    }
    const known = new Set(entry.places.map((place) => JSON.stringify(place)))
    for (const place of places) {
      const text = JSON.stringify(place)
      if (known.has(text)) continue
      known.add(text)
      entry.places.push(place)
      changed = true
    }
  }
  return changed
}

/**
 * @param files    what the sources hold now: `{ key, source, size?, type?, places }`
 * @param download (file) => Promise<{ bytes, type }>
 */
export async function runFileCopy({ store, passphrase, files, download, concurrency = 4, now = new Date(), log = () => {} }) {
  const stored = new Set((await store.list("files/")).map((o) => o.key))
  const index = await openIndex({ store, passphrase, stored })

  let saving = Promise.resolve()
  const save = () => {
    saving = saving.then(async () => store.put(INDEX_KEY, await lockBytesAsync(Buffer.from(JSON.stringify(index)), passphrase)))
    return saving
  }
  const today = now.toISOString().slice(0, 10)
  if (addToIndex(index, files, today) || !stored.has(INDEX_KEY)) await save()

  const missing = files.filter((file) => !stored.has(file.key))
  const of = (list, source) => list.filter((f) => f.source === source).length
  log(`Files at the sources: ${of(files, "supabase")} in Supabase, ${of(files, "cloudinary")} on Cloudinary.`)
  log(`Already copied: ${files.length - missing.length}. To copy: ${missing.length}.`)

  const copied = { supabase: { files: 0, bytes: 0 }, cloudinary: { files: 0, bytes: 0 } }
  const failures = new Map()
  let next = 0
  let done = 0
  let stop = null
  const worker = async () => {
    while (next < missing.length && !stop) {
      const file = missing[next++]
      try {
        let got
        try {
          got = await download(file)
        } catch (error) {
          const reason = `${file.source}, ${error.reason ?? "no answer"}`
          failures.set(reason, (failures.get(reason) ?? 0) + 1)
          continue
        }
        await store.put(file.key, await lockBytesAsync(got.bytes, passphrase))
        Object.assign(index.files[file.key], { size: got.bytes.length, type: got.type ?? null, sha256: sha256(got.bytes) })
        delete index.files[file.key].lost
        copied[file.source].files++
        copied[file.source].bytes += got.bytes.length
        if (++done % SAVE_EVERY === 0) {
          await save()
          log(`Copied ${done} of ${missing.length}.`)
        }
      } catch (error) {
        stop ??= error // the storage itself failed: the rest would fail too
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  if (stop) throw stop

  // The index against storage, not only against today's sources: what left the app can still be missing.
  const current = new Set(files.map((file) => file.key))
  const gone = Object.entries(index.files).filter(([key]) => !stored.has(key) && !current.has(key)).map(([, entry]) => entry)
  const copiedThenGone = gone.filter((entry) => entry.sha256).length
  const reported = gone.filter((entry) => !entry.sha256 && entry.lost).length
  const neverCopied = gone.filter((entry) => !entry.sha256 && !entry.lost)
  for (const entry of neverCopied) entry.lost = today // said once, so the daily alarm keeps meaning something
  if (done || neverCopied.length) await save()
  if (reported) log(`Never copied and no longer in the app, reported before: ${reported}.`)

  for (const [source, { files: n, bytes }] of Object.entries(copied)) log(`Copied from ${source}: ${n} files, ${bytes} bytes.`)
  const problems = []
  const failed = missing.length - done
  if (failed) {
    const reasons = [...failures].map(([reason, n]) => `  ${n} from ${reason}`).join("\n")
    problems.push(`${failed} file(s) could not be copied and are missing from storage.\n${reasons}`)
  }
  if (copiedThenGone) {
    problems.push(`${copiedThenGone} copied file(s) are gone from storage and from the app: they cannot be copied again.`)
  }
  if (neverCopied.length) {
    problems.push(`${neverCopied.length} file(s) left the app before they were copied and cannot be recovered. Reported only once.`)
  }
  if (problems.length) throw new SafeError(problems.join("\n"))
  return { copied: done }
}
