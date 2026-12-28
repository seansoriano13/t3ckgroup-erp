// Pure helpers for scripts/access-check.mjs: where a run may point, how Postgres
// combines a table's policies, and how two runs are compared (#1833).
import { createHash } from "node:crypto"

/** Right key -> plain name. */
export const RIGHTS = {
  sales: "Sales",
  retail: "Retail",
  bug_reports: "Bug Reports",
  purchasing: "Purchasing",
  finance: "Finance",
  logistics: "Logistics",
  task_flow: "Task Flow",
  leave_management: "Leave management",
  flow_editor: "Flow editor",
  hr: "HR",
  super_admin: "Super Admin",
}

const LOOPBACK = /^(127\.0\.0\.1|localhost)$/

/** Who and where a connection string points, password left out. */
function address(url) {
  const u = new URL(url)
  return `${decodeURIComponent(u.username)}@${u.hostname}/${u.pathname}`
}

/** Why this target and URL may not be used, or null. */
export function targetRefusal({ target, url, prodUrl, wantTables = false }) {
  if (!["local", "staging", "prod"].includes(target)) return "The target is local, staging or prod."
  if (target === "prod" && wantTables) return "The table check is never run on prod. Prod compares rights only."
  if (target === "local" && !LOOPBACK.test(new URL(url).hostname)) return "local takes a 127.0.0.1 address only."
  if (target === "staging" && prodUrl && address(url) === address(prodUrl)) {
    return "The staging address is the same as the prod one, so it is refused."
  }
  return null
}

/**
 * One expression for the rows a command's policies let through, the way Postgres
 * builds it: permissive policies OR-ed, restrictive ones AND-ed on top, FOR ALL
 * counting for every command. `part` "check" is WITH CHECK, which falls back to
 * USING. No permissive policy lets nothing through.
 */
export function policyExpression(policies, command, part) {
  const code = { insert: "a", update: "w", delete: "d" }[command]
  const applies = policies.filter((p) => p.cmd === code || p.cmd === "*")
  const text = (p) => (part === "check" ? (p.check ?? p.using) : p.using) ?? "true"
  const permissive = applies.filter((p) => p.permissive).map((p) => `(${text(p)})`)
  if (!permissive.length) return "false"
  const restrictive = applies.filter((p) => !p.permissive).map((p) => `(${text(p)})`)
  return [`(${permissive.join(" or ")})`, ...restrictive].join(" and ")
}

/**
 * The same expression with each call of a helper that takes nothing and cannot
 * change within a query (get_employee_id(), auth.jwt()) worked out once instead
 * of once per row. The answer is the same; a run is many times faster.
 */
export function callOnce(expression, helpers) {
  return expression.replace(/(?<![\w."])((?:[a-z_]\w*\.)?[a-z_]\w*)\(\)/g, (call, name) =>
    helpers.has(name) ? `(select ${call})` : call,
  )
}

const LEVEL = { full: "Full access", view: "View only", none: "no access" }
const rightName = (key) => RIGHTS[key] ?? key

const OPERATIONS = { read: "rows they can read", insert: "can add rows", update: "rows they can change", delete: "rows they can delete" }
const shown = (value) => (value === true ? "yes" : value === false ? "no" : String(value))

/**
 * Every difference between two runs, each in plain words, plus notes on what
 * could not be compared.
 */
export function compareRuns(before, after) {
  const differences = []
  const notes = []
  const people = new Map(after.people.map((p) => [p.id, p]))
  const seen = new Set()
  const add = (person, subject, text) => differences.push({ person, subject, text })

  const bothTables = Boolean(before.tables && after.tables)
  if (!bothTables) notes.push("Tables were not compared: at least one run has rights only.")
  const tables = bothTables ? Object.keys(before.tables).filter((t) => t in after.tables) : []
  if (bothTables) {
    for (const t of Object.keys(after.tables)) if (!(t in before.tables)) notes.push(`${t} is only in the second run.`)
    for (const t of Object.keys(before.tables)) if (!(t in after.tables)) notes.push(`${t} is only in the first run.`)
  }

  for (const old of before.people) {
    const now = people.get(old.id)
    if (!now) {
      add(old.name, "person", `${old.name} is only in the first run (no longer active?).`)
      continue
    }
    seen.add(old.id)

    for (const key of new Set([...Object.keys(old.rights), ...Object.keys(now.rights)])) {
      const a = old.rights[key] ?? "none"
      const b = now.rights[key] ?? "none"
      if (a !== b) add(old.name, key, `${old.name}, ${rightName(key)}: was ${LEVEL[a]}, now ${LEVEL[b]}.`)
    }

    for (const table of tables) {
      for (const [op, label] of Object.entries(OPERATIONS)) {
        const a = old.tables[table]?.[op]
        const b = now.tables[table]?.[op]
        if (a === b) continue
        const [was, is] = [before.tables[table], after.tables[table]]
        const moved = was === is || op === "insert" ? "" : ` The table itself went from ${was} to ${is} rows, so this may be new data.`
        add(old.name, table, `${old.name}, ${table}, ${label}: was ${shown(a)}, now ${shown(b)}.${moved}`)
      }
    }
  }
  for (const now of after.people) {
    if (!seen.has(now.id)) add(now.name, "person", `${now.name} is only in the second run (new, or active again).`)
  }
  return { differences, notes }
}

/** Counts only, so it can be printed without naming anyone. */
export function summarize(differences) {
  const bySubject = new Map()
  for (const d of differences) {
    if (!bySubject.has(d.subject)) bySubject.set(d.subject, new Set())
    bySubject.get(d.subject).add(d.person)
  }
  return [...bySubject]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([subject, people]) => `  ${subject}: ${people.size} ${people.size === 1 ? "person" : "people"}`)
}

/**
 * One short code for everyone's rights. Two runs with the same code gave every person the same rights,
 * so runs taken days apart can be compared without keeping a file that names people. "No access" is left
 * out, because a database without the engine does not list the rights the engine added.
 */
export function fingerprint(run) {
  const held = run.people.flatMap((p) =>
    Object.entries(p.rights).filter(([, level]) => level !== "none").map(([key, level]) => `${p.id} ${key} ${level}`),
  )
  const people = run.people.map((p) => p.id)
  return createHash("sha256").update([...people, ...held].sort().join("\n")).digest("hex").slice(0, 16)
}
