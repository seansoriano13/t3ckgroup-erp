/**
 * Gets uploaded files back out of the outside storage (#1835). The locked index says which stored key is
 * which file in the app; every file is checked against the index before it is handed over.
 */
import { INDEX_KEY, openIndex } from "./fileCopy.mjs"
import { supabaseFiles, originalLink } from "./fileSources.mjs"
import { sha256, unlockBytesAsync } from "./backupLock.mjs"
import { SafeError } from "./backupSettings.mjs"
import { withRetries } from "./retry.mjs"

/** The index, and when each stored file was written. Reads only. */
export async function loadCopies({ store, passphrase }) {
  const stored = new Map((await store.list("files/")).map((o) => [o.key, o.lastModified]))
  if (!stored.has(INDEX_KEY)) throw new SafeError("There is no file index in storage.")
  return { stored, index: await openIndex({ store, passphrase, stored }) }
}

/**
 * Every stored copy of one place in the app, newest first. `query` is `{ bucket, path }`, `{ link }` or
 * `{ table, column, row }`, where `row` is the row's id.
 */
export function findFiles({ index, stored }, query) {
  const matches = (place) => {
    if (query.bucket) return place.bucket === query.bucket && place.path === query.path
    if (query.link) return place.link !== undefined && originalLink(place.link) === originalLink(query.link)
    return place.table === query.table && place.column === query.column && Object.values(place.row ?? {}).map(String).includes(query.row)
  }
  return Object.entries(index.files)
    .filter(([key, entry]) => stored.has(key) && entry.places.some(matches))
    .sort(([a], [b]) => stored.get(b) - stored.get(a))
    .map(([key, entry]) => ({ key, ...entry }))
}

/** `verified` says what the bytes were checked against: the index's hash, or its size, or nothing. */
export async function openFile({ store, passphrase }, file) {
  const bytes = await unlockBytesAsync(await store.get(file.key), passphrase)
  const verified = file.sha256 ? "hash" : file.size != null ? "size" : "nothing"
  if ((file.sha256 && sha256(bytes) !== file.sha256) || (file.size != null && bytes.length !== file.size)) {
    throw new SafeError("A stored file does not match the index.")
  }
  return { bytes, verified }
}

const starts = (bytes, text, at = 0) => bytes.subarray(at, at + text.length).equals(Buffer.from(text, "latin1"))
const IMAGE = (b) =>
  starts(b, "\xff\xd8\xff") || starts(b, "\x89PNG") || starts(b, "GIF8") || starts(b, "BM")
  || (starts(b, "RIFF") && starts(b, "WEBP", 8)) || (starts(b, "ftyp", 4) && /^(heic|heix|mif1|avif)/.test(b.toString("latin1", 8, 12)))
const ZIP = (b) => starts(b, "PK\x03\x04") || starts(b, "PK\x05\x06")
const SIGNATURES = [
  { of: /\.pdf$|^application\/pdf/, test: (b) => b.subarray(0, 1024).includes("%PDF") },
  { of: /\.(docx|xlsx|pptx|zip)$|openxmlformats|^application\/(x-)?zip/, test: ZIP },
  { of: /\.(doc|xls|ppt)$|^application\/(msword|vnd\.ms-)/, test: (b) => starts(b, "\xd0\xcf\x11\xe0") || ZIP(b) },
  { of: /^image\/(jpe?g|png|gif|webp|bmp|heic|heif|avif)|\.(jpe?g|png|gif|webp|heic|avif)$/, test: IMAGE },
  { of: /^video\/webm|^audio\/webm|\.webm$/, test: (b) => starts(b, "\x1a\x45\xdf\xa3") },
  { of: /^(video|audio)\/(mp4|quicktime|x-m4a)|\.(mp4|mov|m4a)$/, test: (b) => starts(b, "ftyp", 4) || starts(b, "moov", 4) },
]

/** Whether the file starts the way its type says. `null` when no signature is known for the type. */
export function signatureMatches(bytes, type, name = "") {
  const mime = (type ?? "").toLowerCase().split(";")[0]
  const file = name.toLowerCase().split(/[?#]/)[0]
  // The type says more than the name; a generic type says nothing.
  const rule = SIGNATURES.find((s) => mime && mime !== "application/octet-stream" && s.of.test(mime)) ?? SIGNATURES.find((s) => s.of.test(file))
  return rule ? rule.test(bytes) : null
}

export const nameOf = (file) => file.places[0].path ?? file.places[0].link

const decoded = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text // a name with a stray "%" is not encoded
  }
}

/** A name safe to write on any computer, keeping the extension. */
export const safeName = (text) => decoded(text.split(/[?#]/)[0].split("/").at(-1)).replace(/[^\w.() -]/g, "_").slice(-120)

/** The number a person typed for `sample`. */
export function sampleCount(text) {
  const count = Number(text)
  if (!/^\d+$/.test(text) || count < 1) throw new SafeError("Give the sample size as a whole number above 0.")
  return count
}

/** A random sample of one source's stored files. */
export function sampleFiles({ index, stored }, source, count, random = Math.random) {
  const all = Object.entries(index.files).filter(([key, e]) => e.source === source && stored.has(key)).map(([key, e]) => ({ key, ...e }))
  const picked = []
  while (picked.length < count && all.length) picked.push(...all.splice(Math.floor(random() * all.length), 1))
  return picked
}

/**
 * The stored copy of each file a restored database lists in storage.objects: the exact version when it was
 * copied, else the newest copy of that bucket and path (so a second run still finds them).
 */
export function copiesFor(copies, objects) {
  return supabaseFiles(objects).map((wanted) => {
    const file = copies.stored.has(wanted.key) && copies.index.files[wanted.key]
      ? { key: wanted.key, ...copies.index.files[wanted.key] }
      : findFiles(copies, wanted)[0]
    return { bucket: wanted.bucket, path: wanted.path, type: wanted.type, file }
  })
}

/** Uploads the files the restored database lists. Returns how many, their bytes, and how many have no copy. */
export async function putBack({ store, passphrase, copies, objects, upload, concurrency = 4, open = openFile }) {
  const wanted = copiesFor(copies, objects)
  const done = { files: 0, bytes: 0, missing: 0 }
  let next = 0
  let failed = false
  const worker = async () => {
    while (next < wanted.length && !failed) {
      const { bucket, path, type, file } = wanted[next++]
      if (!file) {
        done.missing++
        continue
      }
      try {
        const { bytes } = await open({ store, passphrase }, file)
        await upload({ bucket, path, type: type ?? file.type, bytes })
        done.files++
        done.bytes += bytes.length
      } catch (error) {
        failed = true // the other workers start nothing new, so the command ends with the error
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return done
}

const UPLOAD_TRIES = 4

/**
 * Upload over the storage API of the target project, replacing whatever is there. A server error or no answer
 * is tried again, a few times, so one passing failure does not stop a put-back of thousands of files.
 */
export function createUploader({ supabaseUrl, serviceKey, fetchImpl = fetch, delayMs = 2000 }) {
  const base = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object`
  return async ({ bucket, path, type, bytes }) => {
    const result = await withRetries(UPLOAD_TRIES, delayMs, async () => {
      const response = await fetchImpl(`${base}/${[bucket, ...path.split("/")].map(encodeURIComponent).join("/")}`, {
        method: "POST",
        body: bytes,
        headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": type || "application/octet-stream", "x-upsert": "true" },
      })
      await response.body?.cancel()
      if (response.ok) return { value: true }
      return { reason: `HTTP ${response.status}`, final: response.status < 500 && response.status !== 429 }
    })
    if (!("value" in result)) throw new SafeError(`A file could not be uploaded (${result.reason}).`)
  }
}
