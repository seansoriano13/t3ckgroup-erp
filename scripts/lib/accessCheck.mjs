// Pure helpers for scripts/access-check.mjs: where a run may point, how Postgres
// combines a table's policies, and how two runs are compared (#1833).

/** Right key -> [old switch column on employees, plain name]. */
export const RIGHTS = {
  sales: ["has_sales_flow", "Sales"],
  retail: ["has_retail_access", "Retail"],
  bug_reports: ["has_bug_report_access", "Bug Reports"],
  purchasing: ["has_purchasing_flow", "Purchasing"],
  finance: ["has_finance_flow", "Finance"],
  logistics: ["has_logistics_flow", "Logistics"],
  task_flow: ["has_task_flow", "Task Flow"],
  leave_management: ["can_manage_leaves", "Leave management"],
  flow_editor: ["can_edit_sales_flows", "Flow editor"],
  hr: ["is_hr", "HR"],
  super_admin: ["is_super_admin", "Super Admin"],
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

/** "full", "view" or "none": the engine's answer where there is one, else the switch. */
export function answer(right) {
  return right?.engine ?? (right?.switch ? "full" : "none")
}

const LEVEL = { full: "Full access", view: "View only", none: "no access" }
const rightName = (key) => RIGHTS[key]?.[1] ?? key

/** Rights where one run's old switch and engine do not agree. */
export function mismatches(run) {
  const found = []
  for (const person of run.people) {
    for (const [key, right] of Object.entries(person.rights)) {
      if (right.engine === null || right.switch === null) continue
      if ((right.engine === "full") === right.switch) continue
      found.push({
        person: person.name,
        subject: key,
        text: `${person.name}, ${rightName(key)}: the old switch is ${right.switch ? "on" : "off"}, the engine says ${LEVEL[right.engine]}.`,
      })
    }
  }
  return found
}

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
      const a = old.rights[key]
      const b = now.rights[key]
      if (answer(a) !== answer(b)) {
        add(old.name, key, `${old.name}, ${rightName(key)}: was ${LEVEL[answer(a)]}, now ${LEVEL[answer(b)]}.`)
      } else if (Boolean(a?.switch) !== Boolean(b?.switch)) {
        add(old.name, key, `${old.name}, ${rightName(key)} (old switch): was ${a?.switch ? "on" : "off"}, now ${b?.switch ? "on" : "off"}.`)
      }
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
