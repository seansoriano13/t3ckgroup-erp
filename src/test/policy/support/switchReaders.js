/**
 * Which database objects still read an old access switch on `employees` (#1842,
 * spec #1830). Reads the live catalogue, not the migration files.
 *
 * Covers function bodies, policy rules and views. Trigger definitions are not
 * looked at: `AFTER UPDATE OF <switch>` only names the column.
 *
 * Calls such as `is_super_admin()` are not reads, and neither is the
 * `AS is_super_admin` Postgres prints after them. Comments and `raise` messages
 * are ignored. Anything else that says a switch's name counts, so a result
 * column of the same name has to go on the allow-list.
 */
import { sql } from "./stack.js"

export const SWITCH_COLUMNS = [
    "has_sales_flow",
    "has_retail_access",
    "has_bug_report_access",
    "has_purchasing_flow",
    "has_finance_flow",
    "has_logistics_flow",
    "has_task_flow",
    "can_manage_leaves",
    "can_edit_sales_flows",
    "is_hr",
    "is_super_admin",
]

const readIn = (source) => {
    const code = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/--[^\n]*/g, "")
        .replace(/\braise\s+\w+\s+'(?:[^']|'')*'/gi, "")
    return SWITCH_COLUMNS.filter((column) =>
        new RegExp(`(?<!\\bAS\\s)\\b${column}\\b(?!["']?\\s*\\()`, "i").test(code),
    )
}

/**
 * `[{ kind, name, table, columns }]` for every function, policy and view naming
 * a switch. `name` is the function or view name, or `table.policy name` for a
 * policy (`table` is set for policies only). `allow` lists names to leave out.
 */
export async function switchReaders({ allow = [] } = {}) {
    const { rows } = await sql().query(`
        select 'function' as kind, p.proname as name, null as "table",
               coalesce(pg_get_function_sqlbody(p.oid), p.prosrc) as source
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname not in ('pg_catalog', 'information_schema')
        union all
        select 'policy', tablename || '.' || policyname, tablename,
               coalesce(qual, '') || ' ' || coalesce(with_check, '')
          from pg_policies
        union all
        select 'view', viewname, null, definition from pg_views
         where schemaname not in ('pg_catalog', 'information_schema')
        union all
        select 'view', matviewname, null, definition from pg_matviews`)
    return rows
        .map(({ source, ...row }) => ({ ...row, columns: readIn(source ?? "") }))
        .filter((row) => row.columns.length && !allow.includes(row.name))
}
