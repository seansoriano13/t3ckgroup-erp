/**
 * What a restore may do, decided without touching anything (#1835): which target is allowed, and which
 * entries of a dump go into a Supabase project that already has its own sign-in, storage and realtime parts.
 */
import { SafeError } from "./backupSettings.mjs"

/** Public already: the header of supabase/schema/prod.sql names it. */
export const PROD_REF = "epqmberwewztzbrkhhss"

const isLocalHost = (host) => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(host)

export function projectRef(url) {
  const { username, hostname } = new URL(url)
  return /^postgres\.([a-z0-9]+)$/.exec(username)?.[1]
    ?? /^(?:db\.)?([a-z0-9]+)\.supabase\.co$/.exec(hostname)?.[1]
    ?? null
}

/** A target on this computer is allowed. Any other has to be named, and prod has to be named twice. */
export function assertSafeTarget(url, { intoProject, thisIsProd = false } = {}) {
  if (isLocalHost(new URL(url).hostname)) return
  const ref = projectRef(url)
  if (!ref || ref !== intoProject) {
    throw new SafeError("Refused: the target is not on this computer. Name it with --into-project <its project ref>. Nothing was changed.")
  }
  if (ref === PROD_REF && !thisIsProd) {
    throw new SafeError("Refused: the target is PROD. Only with --this-is-prod as well. Nothing was changed.")
  }
}

const TYPES = [
  "PUBLICATION TABLES IN SCHEMA", "MATERIALIZED VIEW DATA", "SEQUENCE OWNED BY", "PUBLICATION TABLE", "MATERIALIZED VIEW",
  "CHECK CONSTRAINT", "FK CONSTRAINT", "EVENT TRIGGER", "ROW SECURITY", "SEQUENCE SET", "TABLE ATTACH",
  "INDEX ATTACH", "DEFAULT ACL", "TABLE DATA",
]

/** The lines of `pg_restore --list`. `rest` is the object's name followed by its owner (which may be empty). */
export function parseToc(text) {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = /^\d+; \d+ \d+ (.*)$/.exec(line)
    if (!match) return []
    const body = match[1]
    const type = TYPES.find((t) => body.startsWith(`${t} `)) ?? body.slice(0, body.indexOf(" "))
    const after = body.slice(type.length + 1)
    const schema = after.slice(0, after.indexOf(" "))
    const rest = after.slice(schema.length + 1)
    const cut = rest.lastIndexOf(" ")
    return [{ line, type, schema, name: rest.slice(0, cut), owner: rest.slice(cut + 1) }]
  })
}

/** Schemas a Supabase project brings, or fills itself, whether or not they exist yet. */
const ALWAYS_PLATFORM = new Set(["cron", "net", "vault"])
/** Their rows belong to the new project, or cannot be used in it. */
const NOT_LOADED = [
  { table: /^(auth\.schema_migrations|storage\.migrations|supabase_functions\.migrations|realtime\..*)$/, why: "the new project keeps its own" },
  { table: /^vault\.secrets$/, why: "Vault secrets must be set again" },
  { table: /^net\./, why: "queued web calls are not restored" },
  { table: /^cron\.job_run_details$/, why: "run history" },
]

export const notLoaded = (table) => NOT_LOADED.find((rule) => rule.table.test(table))?.why ?? null

/**
 * @param target `{ role, schemas, tables, extensions, triggers, policies, eventTriggers, publications }`, the
 *               last seven being Sets of names (`schema.table`, `schema.table.name`)
 * @returns `data`, the rows for the platform's own tables; `keep`, everything else; the tables whose rows are
 *          left out with the reason; and the app's own schemas
 */
export function planRestore(entries, target) {
  const platform = (schema) => ALWAYS_PLATFORM.has(schema) || (schema !== "-" && schema !== "public" && target.schemas.has(schema))
  const keep = []
  const data = []
  const leftOut = new Map()
  const own = new Set(["public"])

  const wanted = ({ type, schema, name, owner }) => {
    const words = name.split(" ")
    if (type === "EXTENSION") return !target.extensions.has(name)
    if (type === "SCHEMA") {
      if (target.schemas.has(name)) return false
      own.add(name)
      return true
    }
    if (type === "EVENT TRIGGER") return !target.eventTriggers.has(words[0])
    // The realtime service makes the second one itself; the app's tables are in "supabase_realtime".
    if (type === "PUBLICATION") return !target.publications.has(words[0]) && words[0] !== "supabase_realtime_messages_publication"
    if (type === "DEFAULT ACL") return owner === target.role && !platform(schema)
    if (schema === "-" && (words[0] === "EXTENSION" || (type === "COMMENT" && words[0] === "SCHEMA"))) return false
    if (schema === "-" && words[0] === "SCHEMA") return words[1] === "public" || (!target.schemas.has(words[1]) && !ALWAYS_PLATFORM.has(words[1]))
    if (!platform(schema)) return true

    if (type === "TABLE DATA" || type === "SEQUENCE SET") {
      const table = `${schema}.${words[0]}`
      const why = notLoaded(table) ?? (ALWAYS_PLATFORM.has(schema) ? "restored separately" : null)
        ?? (target.tables.has(table) ? null : "the new project has no such table, or does not let it be written")
      if (why && type === "TABLE DATA") leftOut.set(table, why)
      return !why
    }
    // What the app added on top of the platform's own tables.
    if (type === "TRIGGER") return !target.triggers.has(`${schema}.${words[0]}.${words.slice(1).join(" ")}`)
    if (type === "POLICY") return !target.policies.has(`${schema}.${words[0]}.${words.slice(1).join(" ")}`)
    return false
  }

  for (const entry of entries) {
    if (!wanted(entry)) continue
    const rows = (entry.type === "TABLE DATA" || entry.type === "SEQUENCE SET") && platform(entry.schema)
    ;(rows ? data : keep).push(entry.line)
  }
  return { keep, data, leftOut, ownSchemas: [...own] }
}

/** `pg_restore` output without the COPY blocks that carry no rows. */
export const withoutEmptyTables = (sql) => sql.replace(/^COPY [^\n]* FROM stdin;\r?\n\\\.\r?$/gm, "")

const quoted = (name) => (/^[a-z_][a-z0-9_$]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`)
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `pg_restore --data-only` output for one table, pointed at a side table so nothing live is touched. */
export function intoSideTable(sql, schema, table) {
  const copy = new RegExp(`^COPY ${escaped(quoted(schema))}\\.(?:${escaped(quoted(table))}|"${escaped(table)}") `, "m")
  if (!copy.test(sql)) throw new SafeError("The copy holds no rows for that table.")
  return sql.replace(copy, `COPY recovery.${quoted(table)} `).replace(/^SELECT pg_catalog\.setval.*$/gm, "")
}
