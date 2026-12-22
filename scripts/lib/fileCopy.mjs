/**
 * Copies uploaded files to the outside storage (#1834): each once, locked, under a key that says nothing.
 * `files/index.json.enc` is the locked list of what each key is and where the app uses it. It only grows,
 * and it is saved before anything is copied, so a run that stops half way leaves no file nobody can place.
 */
import { lockBytesAsync, sha256, unlockBytes, unlockBytesAsync } from "./backupLock.mjs"
import { SafeError } from "./backupSettings.mjs"
import { stampFor } from "./backupHealth.mjs"

export const INDEX_KEY = "files/index.json.enc"
/** When a run last finished successfully, so the noon check can tell. Outside files/: it is not a copy. */
export const FINISHED_KEY = "status/files-last-run.json"
const SAVE_EVERY = 100

const USE_DATED = "A dated copy under daily/ can be used: put the newest one that opens back as files/index.json.enc."

/** The index in storage. Never a fresh one while anything is already there: it could not be rebuilt. */
export async function openIndex({ store, passphrase, stored }) {
  if (!stored.has(INDEX_KEY)) {
    if (stored.size) throw new SafeError(`Copied files are in storage but their index is missing. Nothing was changed. ${USE_DATED}`)
    return { version: 1, files: {} }
  }
  const locked = await store.get(INDEX_KEY)
  try {
    const index = JSON.parse(unlockBytes(locked, passphrase))
    if (index.version === 1 && index.files) return index
  } catch {
    // said below
  }
  throw new SafeError(`The file index in storage cannot be opened: wrong password or damaged. Nothing was changed. ${USE_DATED}`)
}

export async function filesFinishedAt(store) {
  if (!(await store.list(FINISHED_KEY)).some((o) => o.key === FINISHED_KEY)) return null
  const time = new Date(JSON.parse(await store.get(FINISHED_KEY)).finishedAt)
  return Number.isNaN(time.getTime()) ? null : time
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
export async function runFileCopy({ store, passphrase, files, download, concurrency = 4, now = new Date(), clock = () => new Date(), log = () => {} }) {
  const stored = new Set((await store.list("files/")).map((o) => o.key))
  const index = await openIndex({ store, passphrase, stored })

  let saving = Promise.resolve()
  const save = () => {
    saving = saving.catch(() => {}).then(async () => store.put(INDEX_KEY, await lockBytesAsync(Buffer.from(JSON.stringify(index)), passphrase)))
    return saving
  }
  const today = now.toISOString().slice(0, 10)
  if (addToIndex(index, files, today) || !stored.has(INDEX_KEY)) await save()

  let changed = 0
  /** Saves now and then, so a run that is killed has little to read back. */
  const noteChange = async () => {
    if (++changed % SAVE_EVERY === 0) await save()
  }
  /** `concurrency` at a time. A throw is the storage itself failing: the rest would fail too. */
  const inParallel = async (items, work) => {
    let next = 0
    let stop = null
    const worker = async () => {
      while (next < items.length && !stop) {
        try {
          await work(items[next++])
        } catch (error) {
          stop ??= error
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))
    if (stop) throw stop
  }

  const unreadable = new Set()
  const copied = { supabase: { files: 0, bytes: 0 }, cloudinary: { files: 0, bytes: 0 } }
  const failures = new Map()
  let missing = []
  let done = 0

  /** A run that was cut off leaves stored copies the index has no checksum for: read them back. */
  const fillIn = async ([key, entry]) => {
    const locked = await store.get(key)
    let plain
    try {
      plain = await unlockBytesAsync(locked, passphrase)
    } catch {
      plain = null
    }
    if (!plain || (entry.size !== null && plain.length !== entry.size)) return void unreadable.add(key)
    Object.assign(entry, { size: plain.length, sha256: sha256(plain) })
    await noteChange()
  }

  const copy = async (file) => {
    let got
    try {
      got = await download(file)
    } catch (error) {
      const reason = `${file.source}, ${error.reason ?? "no answer"}`
      failures.set(reason, (failures.get(reason) ?? 0) + 1)
      return
    }
    await store.put(file.key, await lockBytesAsync(got.bytes, passphrase))
    Object.assign(index.files[file.key], { size: got.bytes.length, type: got.type ?? null, sha256: sha256(got.bytes) })
    delete index.files[file.key].lost
    stored.add(file.key)
    unreadable.delete(file.key)
    copied[file.source].files++
    copied[file.source].bytes += got.bytes.length
    await noteChange()
    if (++done % SAVE_EVERY === 0) log(`Copied ${done} of ${missing.length}.`)
  }

  try {
    const unchecked = Object.entries(index.files).filter(([key, entry]) => stored.has(key) && !entry.sha256)
    await inParallel(unchecked, fillIn)
    if (unchecked.length) log(`Stored copies read back: ${unchecked.length}. Cannot be opened: ${unreadable.size}.`)
    // A copy that cannot be opened is no copy.
    for (const key of unreadable) stored.delete(key)

    missing = files.filter((file) => !stored.has(file.key))
    const of = (list, source) => list.filter((f) => f.source === source).length
    log(`Files at the sources: ${of(files, "supabase")} in Supabase, ${of(files, "cloudinary")} on Cloudinary.`)
    log(`Already copied: ${files.length - missing.length}. To copy: ${missing.length}.`)
    await inParallel(missing, copy)
  } catch (error) {
    await save().catch(() => {}) // keep what was learnt; the first failure is the one to report
    throw error
  }

  // The index against storage, not only against today's sources: what left the app can still be missing.
  const current = new Set(files.map((file) => file.key))
  const gone = Object.entries(index.files).filter(([key]) => !stored.has(key) && !current.has(key))
  const wasCopied = ([key, entry]) => entry.sha256 || unreadable.has(key)
  const copiedThenGone = gone.filter(wasCopied).length
  const neverStored = gone.filter((item) => !wasCopied(item)).map(([, entry]) => entry)
  const reported = neverStored.filter((entry) => entry.lost).length
  const neverCopied = neverStored.filter((entry) => !entry.lost)
  for (const entry of neverCopied) entry.lost = today // said once, so the daily alarm keeps meaning something
  await save()
  // Read back, then kept by date: a bad index could not be rebuilt, and daily/ expires the old ones.
  const kept = await store.get(INDEX_KEY)
  let opened
  try {
    opened = unlockBytes(kept, passphrase).toString()
  } catch {
    opened = null
  }
  if (opened !== JSON.stringify(index)) throw new SafeError(`The saved file index does not open back to what was saved. ${USE_DATED}`)
  await store.put(`daily/${stampFor(now)}.files-index.json.enc`, kept)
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
  await store.put(FINISHED_KEY, Buffer.from(JSON.stringify({ finishedAt: clock().toISOString() })))
  return { copied: done }
}
