/**
 * CI only: what the made-up restore test and the proof with the real copy share. A new, empty local Supabase
 * stack to restore into, a second restore of the same dump to compare owners and permissions with, and
 * the comparison itself. Prints nothing.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { psql } from "../lib/restore.mjs"
import { restoreCheck } from "../lib/restoreCheck.mjs"

export const TARGET_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
const SKIPPED_SERVICES = "studio,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta,mailpit"

/** A stack with no migrations of ours, which is what a new project is. */
export function startFreshStack() {
  const workdir = mkdtempSync(join(tmpdir(), "restore-target-"))
  mkdirSync(join(workdir, "supabase"))
  writeFileSync(join(workdir, "supabase", "config.toml"), 'project_id = "recovery-target"\n[db]\nmajor_version = 17\n')
  const started = spawnSync("supabase", ["start", "--workdir", workdir, "-x", SKIPPED_SERVICES], { encoding: "utf8", maxBuffer: 64 << 20 })
  if (started.status !== 0) throw new Error("The fresh local stack did not start.")
  const status = JSON.parse(execFileSync("supabase", ["status", "--workdir", workdir, "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))
  return { workdir, apiUrl: status.API_URL, anonKey: status.ANON_KEY, serviceKey: status.SERVICE_ROLE_KEY }
}

/** Owners, grants, row level security, policies, triggers and realtime tables of the app's objects. */
function fingerprintSql(schemas) {
  const list = schemas.map((s) => `'${s.replaceAll("'", "''")}'`).join(",")
  const mine = (catalog, oid) => `not exists (select 1 from pg_depend d where d.classid = '${catalog}'::regclass and d.objid = ${oid} and d.deptype = 'e')`
  const acl = (column) => `coalesce((select string_agg(a, ',' order by a) from unnest(${column}::text[]) a), '')`
  const oneLine = (text) => `regexp_replace(coalesce(${text}, ''), '\\s+', ' ', 'g')`
  return `set search_path = '';
  select 'table', format('%I.%I', n.nspname, c.relname), concat_ws(' ', pg_get_userbyid(c.relowner), c.relrowsecurity::text,
      ${acl(`coalesce(c.relacl, acldefault(case when c.relkind = 'S' then 's' else 'r' end::"char", c.relowner))`)})
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in (${list}) and c.relkind in ('r', 'p', 'v', 'm', 'S') and ${mine("pg_class", "c.oid")}
  union all select 'column grant', format('%I.%I.%I', n.nspname, c.relname, a.attname), ${acl("a.attacl")}
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in (${list}) and a.attacl is not null
  union all select 'function', p.oid::regprocedure::text, concat_ws(' ', pg_get_userbyid(p.proowner), p.prosecdef::text,
      ${acl(`coalesce(p.proacl, acldefault('f', p.proowner))`)})
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in (${list}) and ${mine("pg_proc", "p.oid")}
  union all select 'policy', format('%I.%I %s', schemaname, tablename, policyname),
      ${oneLine("concat_ws(' ', cmd, permissive, roles::text, qual, with_check)")}
    from pg_policies where schemaname in (${list}, 'storage', 'auth')
  union all select 'trigger', format('%I.%I %I', n.nspname, c.relname, t.tgname), concat_ws(' ', t.tgenabled::text, ${oneLine("pg_get_triggerdef(t.oid)")})
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_proc p on p.oid = t.tgfoid join pg_namespace f on f.oid = p.pronamespace
    where not t.tgisinternal and f.nspname in (${list})
  union all select 'realtime', format('%I.%I', schemaname, tablename), pubname from pg_publication_tables
    where schemaname in (${list})`
}

const asMap = (lines) =>
  new Map(lines.filter((line) => line.includes("\t")).map((line) => {
    const [kind, name, value = ""] = line.split("\t")
    return [`${kind} ${name}`, value]
  }))

/**
 * With owners and permissions kept, the bare database image refuses the grants and owner changes of the
 * platform's own parts, which it does not have. Nothing of the app's is in them.
 */
const PLATFORM_GRANTS = {
  entry: /./,
  message: /./,
  command: /^(GRANT|REVOKE|ALTER)\b.*(SCHEMA (cron|net|supabase_functions)\b|\b(cron|net|supabase_functions)\.|\bsupabase_functions_admin\b)/,
  why: "platform objects the bare image lacks",
}

/**
 * Restores the dump a second time, as the superuser into an empty database, where nothing but the dump
 * decides owners and permissions. Checks every table's rows against the manifest on the way, and tries to
 * read the Vault secrets with this database's key.
 */
export async function referenceRestore(dumpFile, tables, schemas) {
  const found = { fingerprint: null, vault: null }
  const { problems } = await restoreCheck(dumpFile, tables, {
    owners: true,
    allowed: [PLATFORM_GRANTS],
    async inspect(query) {
      const print = await query(fingerprintSql(schemas), ["-F", "\t", "-v", "ON_ERROR_STOP=1"])
      if (print.code === 0) found.fingerprint = asMap(print.stdout.split(/\r?\n/))
      const secrets = await query("select count(*) from vault.secrets", ["-v", "ON_ERROR_STOP=1"])
      const opened = await query("select count(decrypted_secret) from vault.decrypted_secrets", ["-v", "ON_ERROR_STOP=1"])
      found.vault = { secrets: Number(secrets.stdout.trim()), opened: opened.code === 0 ? Number(opened.stdout.trim()) : 0 }
    },
  })
  return { problems, ...found }
}

/** @returns {Promise<{ compared: number, differences: string[] }>} object names only: they are in the public repo */
export async function comparePermissions(url, reference, schemas) {
  const there = asMap(await psql(url, fingerprintSql(schemas)))
  const names = new Set([...reference.keys(), ...there.keys()])
  const differences = [...names].filter((name) => reference.get(name) !== there.get(name)).sort()
  return { compared: names.size, differences }
}
