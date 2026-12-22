/**
 * What the two places of uploaded files hold (#1834): Supabase storage, listed from storage.objects, and
 * Cloudinary, found by looking for its links in every text and JSON column of `public`, so a new column is
 * covered without a change here. Read only. Returns one entry per file to keep, with every place that uses it.
 */
import { createHash } from "node:crypto"
import pg from "pg"
import { SafeError } from "./backupSettings.mjs"

const CLOUDINARY = "res.cloudinary.com"

const digest = (...parts) => createHash("sha256").update(parts.join("\0")).digest("hex")
export const supabaseKey = (bucket, path, version) => `files/supabase/${digest(bucket, path, version)}.enc`
export const cloudinaryKey = (original) => `files/cloudinary/${digest(original)}.enc`

const count = (text, char) => text.split(char).length - 1

/** Every Cloudinary link inside one string: a bare link, or links within prose, markdown or stringified JSON. */
export function linksIn(text) {
  const found = text.match(/https?:\/\/res\.cloudinary\.com\/(?:(?![,;|]https?:)[^\s"'<>\\`])+/g) ?? []
  return found.map((link) => {
    // Sentence punctuation and unpaired closing brackets belong to the text around the link.
    for (;;) {
      const last = link.at(-1)
      const open = { ")": "(", "]": "[", "}": "{" }[last]
      if (".,;:|!?*".includes(last) || (open && count(link, last) > count(link, open))) link = link.slice(0, -1)
      else return link
    }
  })
}

// Resize, quality and look only. Anything else (a page of a PDF, a signature) may stand for different content.
const HARMLESS = /^(?:(?:c|w|h|q|f|g|dpr|ar)_[^,/]+|fl_attachment(?::[^,/]*)?)$/

/**
 * The link to the file as uploaded. Delivery transformations are dropped only when certain: an ordinary
 * upload, a version after them to mark where the file's own name starts, and nothing but harmless ones.
 * Otherwise the link stays as it is, so at worst the same picture is kept twice.
 */
export function originalLink(link) {
  let url
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.hostname !== CLOUDINARY) return null
  const parts = url.pathname.split("/").slice(1) // cloud, resource type, delivery type, ...
  if (parts.length < 4) return null
  const version = parts.findIndex((part, i) => i >= 3 && /^v\d+$/.test(part))
  if (parts[2] === "upload" && version > 3 && parts.slice(3, version).every((s) => s.split(",").every((t) => HARMLESS.test(t)))) {
    parts.splice(3, version - 3)
  }
  return `https://${CLOUDINARY}/${parts.join("/")}`
}

function* strings(value) {
  if (typeof value === "string") yield value
  else if (value && typeof value === "object") for (const inner of Object.values(value)) yield* strings(inner)
}

/** @param rows `{ table, column, row, value }` */
export function cloudinaryFiles(rows) {
  const files = new Map()
  for (const { table, column, row, value } of rows) {
    for (const text of strings(value)) {
      for (const link of linksIn(text)) {
        const original = originalLink(link)
        if (!original) continue
        const key = cloudinaryKey(original)
        if (!files.has(key)) files.set(key, { key, source: "cloudinary", url: original, places: [] })
        files.get(key).places.push({ table, column, row, link })
      }
    }
  }
  return [...files.values()]
}

/** @param rows storage.objects rows: `{ bucket, path, size, type, etag, updated }` */
export function supabaseFiles(rows) {
  return rows.map(({ bucket, path, size, type, etag, updated }) => ({
    key: supabaseKey(bucket, path, etag || updated),
    source: "supabase",
    bucket,
    path,
    size: size == null ? null : Number(size),
    type: type || null,
    places: [{ bucket, path }],
  }))
}

const OBJECTS_SQL = `
  select bucket_id as bucket, name as path, metadata->>'size' as size, metadata->>'mimetype' as type,
         metadata->>'eTag' as etag, updated_at::text as updated
  from storage.objects order by 1, 2`

const COLUMNS_SQL = `
  select c.relname as "table", a.attname as "column",
         (select array_agg(k.attname::text order by k.attnum) from pg_index i
          join pg_attribute k on k.attrelid = i.indrelid and k.attnum = any (i.indkey)
          where i.indrelid = c.oid and i.indisprimary) as key
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  join pg_type t on t.oid = a.atttypid
  left join pg_type element on element.oid = t.typelem and t.typcategory = 'A'
  left join pg_type base on base.oid = t.typbasetype
  where n.nspname = 'public' and c.relkind = 'r'
    and (coalesce(base.typcategory, element.typcategory, t.typcategory) = 'S'
         or coalesce(base.typname, element.typname, t.typname) in ('json', 'jsonb'))
  order by 1, 2`

const id = (name) => `"${name.replaceAll('"', '""')}"`
const literal = (text) => `'${text.replaceAll("'", "''")}'`

export function linkRowsSql({ table, column, key }) {
  const row = key?.length ? `jsonb_build_object(${key.map((k) => `${literal(k)}, ${id(k)}`).join(", ")})` : "null::jsonb"
  return `select ${row} as row, to_jsonb(${id(column)}) as value from only public.${id(table)}
    where ${id(column)}::text like '%${CLOUDINARY}/%'`
}

/** Both sources, read in one read-only snapshot. */
export async function readSources(dbUrl) {
  const local = /^(127\.0\.0\.1|localhost)$/.test(new URL(dbUrl).hostname)
  const client = new pg.Client({ connectionString: dbUrl, ssl: local ? false : { rejectUnauthorized: false } })
  client.on("error", () => {})
  try {
    await client.connect()
    await client.query("begin isolation level repeatable read read only")
    // A policy must never quietly hide a file from the copy.
    await client.query("set local row_security = off; set local statement_timeout = '10min'")
    const stored = supabaseFiles((await client.query(OBJECTS_SQL)).rows)
    const links = []
    for (const target of (await client.query(COLUMNS_SQL)).rows) {
      for (const { row, value } of (await client.query(linkRowsSql(target))).rows) {
        links.push({ table: target.table, column: target.column, row, value })
      }
    }
    await client.query("commit")
    return [...stored, ...cloudinaryFiles(links)]
  } catch (error) {
    const code = /^[A-Z0-9_]{2,40}$/.test(error.code ?? "") ? ` (${error.code})` : ""
    throw new SafeError(`Reading the list of files failed${code}.`)
  } finally {
    await client.end().catch(() => {})
  }
}
