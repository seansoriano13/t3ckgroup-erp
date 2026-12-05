/**
 * Schema lint (ratchet). Reads the generated schema mirror and fails on NEW
 * findings that are not listed in scripts/schema-lint-baseline.json:
 *   - write policies (insert/update/delete/all) whose using / with check is exactly `true`
 *   - SECURITY DEFINER functions without a fixed search_path
 *   - SECURITY DEFINER functions (not triggers) whose body never mentions the caller
 * The lists may shrink, never grow. A baseline entry that no longer appears
 * also fails, so the lists cannot go stale.
 *
 * Usage: node scripts/schema-lint.mjs [--update] [--file <schema.sql>]
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.join(here, "..")
const DEFAULT_SCHEMA = path.join(repoRoot, "supabase", "schema", "staging.sql")
const BASELINE = path.join(here, "schema-lint-baseline.json")

const CALLER_WORDS = [
  "get_employee_id", "auth.uid", "auth.jwt", "auth.role", "is_super_admin", "is_hr(", "is_head(",
  "_writer(", "can_manage", "sor_access_level", "sor_can_edit", "current_user", "_actor", "caller",
]

// Body of the parenthesis group that opens at `openIdx`, or null.
function balanced(text, openIdx) {
  let depth = 0
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === "(") depth++
    else if (text[i] === ")") {
      depth--
      if (depth === 0) return text.slice(openIdx + 1, i)
    }
  }
  return null
}

function clause(stmt, keyword) {
  const m = new RegExp(`\\b${keyword}\\s*\\(`, "i").exec(stmt)
  if (!m) return null
  const body = balanced(stmt, m.index + m[0].length - 1)
  return body === null ? null : body.replace(/\s+/g, " ").trim().toLowerCase()
}

export function findOpenWritePolicies(sqlText) {
  const found = []
  const re = /^create policy\s+"([^"]+)"\s+on\s+(?:public\.)?"?(\w+)"?([\s\S]*?);\s*$/gim
  let m
  while ((m = re.exec(sqlText))) {
    const [, name, table, rest] = m
    const cmd = /\bfor\s+(select|insert|update|delete|all)\b/i.exec(rest)?.[1]?.toLowerCase()
    if (!cmd || cmd === "select") continue
    if (clause(rest, "using") === "true" || clause(rest, "with check") === "true") {
      found.push(`${table}:${name}`)
    }
  }
  return [...new Set(found)].sort()
}

function definerFunctions(sqlText) {
  const out = []
  const re = /CREATE OR REPLACE FUNCTION\s+(?:public\.)?"?(\w+)"?\s*\(([\s\S]*?)AS \$function\$([\s\S]*?)\$function\$/g
  let m
  while ((m = re.exec(sqlText))) {
    const [, name, head, body] = m
    if (!/SECURITY DEFINER/i.test(head)) continue
    out.push({ name, head, body })
  }
  return out
}

export function findDefinerWithoutSearchPath(sqlText) {
  return [...new Set(definerFunctions(sqlText).filter((f) => !/search_path/i.test(f.head)).map((f) => f.name))].sort()
}

export function findUncheckedDefiner(sqlText) {
  return [
    ...new Set(
      definerFunctions(sqlText)
        .filter((f) => !/RETURNS\s+trigger\b/i.test(f.head))
        .filter((f) => !CALLER_WORDS.some((w) => f.body.includes(w)))
        .map((f) => f.name),
    ),
  ].sort()
}

export function lintSchema(sqlText) {
  return {
    openWritePolicies: findOpenWritePolicies(sqlText),
    definerWithoutSearchPath: findDefinerWithoutSearchPath(sqlText),
    uncheckedDefiner: findUncheckedDefiner(sqlText),
  }
}

const HINTS = {
  openWritePolicies: "restrict the rule: replace `true` with a check on the caller",
  definerWithoutSearchPath: "add `SET search_path = public, pg_temp` to the function",
  uncheckedDefiner: "check the caller inside the function, or revoke EXECUTE from anon and authenticated",
}

function main() {
  const args = process.argv.slice(2)
  const fi = args.indexOf("--file")
  const file = fi >= 0 ? path.resolve(args[fi + 1]) : DEFAULT_SCHEMA
  const current = lintSchema(fs.readFileSync(file, "utf8"))

  if (args.includes("--update")) {
    fs.writeFileSync(BASELINE, JSON.stringify(current, null, 2) + "\n")
    for (const k of Object.keys(current)) console.log(`${k}: ${current[k].length}`)
    return
  }

  const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"))
  let bad = false
  for (const k of Object.keys(HINTS)) {
    const base = new Set(baseline[k] ?? [])
    const now = new Set(current[k])
    for (const n of current[k]) {
      if (!base.has(n)) {
        bad = true
        console.error(`NEW ${k}: ${n} (${HINTS[k]})`)
      }
    }
    for (const n of base) {
      if (!now.has(n)) {
        bad = true
        console.error(`GONE ${k}: ${n} (remove it from scripts/schema-lint-baseline.json, or run --update)`)
      }
    }
  }
  if (bad) process.exit(1)
  console.log("schema lint ok: " + Object.keys(current).map((k) => `${k}=${current[k].length}`).join(", "))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
