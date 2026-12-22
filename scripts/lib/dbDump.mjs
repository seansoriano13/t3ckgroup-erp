/**
 * Dumps the whole database and counts every table's rows in the same exported snapshot, so a restore
 * can be compared exactly. Read only. Needs a session that stays on one server connection (a direct
 * connection or the Supabase session pooler, port 5432); it fails, with no fallback, otherwise.
 */
import pg from "pg"
import { rmSync } from "node:fs"
import { SafeError } from "./backupSettings.mjs"
import { docker } from "./dbDocker.mjs"

/**
 * Every table whose rows pg_dump carries. An extension's own tables are carried only if the extension
 * registered them (pg_cron's jobs, Vault's secrets), and then only the rows its condition selects.
 */
export const TABLES_SQL = `
  select format('%I.%I', n.nspname, c.relname) as name,
         coalesce(e.extcondition[array_position(e.extconfig, c.oid)], '') as condition
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  left join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'
  left join pg_extension e on e.oid = d.refobjid
  where c.relkind = 'r' and c.relpersistence <> 't'
    and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
    and (e.oid is null or c.oid = any (e.extconfig))
  order by 1`

export const countSql = ({ name, condition }) => `select count(*) as rows from only ${name} ${condition}`

const isLocal = (dbUrl) => /^(127\.0\.0\.1|localhost)$/.test(new URL(dbUrl).hostname)

/** Holds one READ ONLY transaction open around `work(snapshotId)` and returns the counts it saw. */
export async function withSnapshot(dbUrl, work) {
  const client = new pg.Client({ connectionString: dbUrl, ssl: isLocal(dbUrl) ? false : { rejectUnauthorized: false } })
  client.on("error", () => {}) // a dropped connection surfaces on the next query
  try {
    await client.connect()
    await client.query("begin isolation level repeatable read read only")
    // A policy must never quietly shorten a count, and the transaction idles while pg_dump runs.
    await client.query("set local row_security = off; set local statement_timeout = 0; set local idle_in_transaction_session_timeout = 0")
    const { rows: [{ id }] } = await client.query("select pg_export_snapshot() as id")
    const tables = []
    for (const table of (await client.query(TABLES_SQL)).rows) {
      const { rows: [{ rows }] } = await client.query(countSql(table))
      tables.push({ ...table, rows: Number(rows) })
    }
    await work(id)
    await client.query("commit") // fails if the connection that held the snapshot was lost
    return { tables }
  } catch (error) {
    if (error instanceof SafeError) throw error
    const code = /^[A-Z0-9_]{2,40}$/.test(error.code ?? "") ? ` (${error.code})` : ""
    throw new SafeError(`Reading the database failed${code}.`)
  } finally {
    await client.end().catch(() => {})
  }
}

export function dumpDatabase({ dbUrl, image = "postgres:17" }) {
  return (file) =>
    withSnapshot(dbUrl, async (snapshot) => {
      const script = 'exec pg_dump "$PGURL" --format=custom --lock-wait-timeout=60000 --snapshot="$SNAPSHOT"'
      const { code } = await docker(
        ["run", "--rm", "--network", "host", "-e", "PGURL", "-e", "SNAPSHOT", "-e", "PGSSLMODE", image, "sh", "-c", script],
        { env: { PGURL: dbUrl, SNAPSHOT: snapshot, PGSSLMODE: isLocal(dbUrl) ? "disable" : "require" }, stdoutFile: file },
      )
      if (code !== 0) {
        rmSync(file, { force: true })
        throw new SafeError(`pg_dump failed (exit ${code}). Its messages are withheld from the public log.`)
      }
    })
}
