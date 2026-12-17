import { readFileSync } from "node:fs"

/**
 * The `create or replace function public.<prefix>...` statements of a migration, and nothing
 * else. Some policy files replay an older migration to prove it re-runs, which puts that
 * migration's functions back; they then put the latest costing functions back from the
 * refusal-codes migration. Replaying the whole file would also put back every IPAS function as
 * it stood on 2026-10-23 and silently undo every later migration for the files that run after.
 */
export function functionStatements(file, prefix) {
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n")
    const chunks = []
    const start = new RegExp(`^create or replace function public\\.${prefix}`, "gm")
    let match
    while ((match = start.exec(text))) {
        const end = text.indexOf("\n$$;", match.index)
        if (end === -1) throw new Error(`${file}: no end for the function at offset ${match.index}`)
        chunks.push(text.slice(match.index, end + 4))
    }
    return chunks
}

/** Replays only the `costing_` functions of a migration. */
export async function replayCostingFunctions(sql, file) {
    for (const statement of functionStatements(file, "costing_")) await sql.query(statement)
}

/**
 * Takes the `costing_` functions exactly as the database has them now and returns a function that
 * puts them back. A test that replays an old migration to prove it re-runs overwrites whatever
 * later migrations did to the same functions; restoring from a snapshot needs no list of the
 * migrations that came after, so a new migration never breaks the files that run after it.
 */
export async function snapshotCostingFunctions(sql) {
    const { rows } = await sql.query(
        `select p.oid::regprocedure::text as sig,
                pg_get_functiondef(p.oid) as def,
                obj_description(p.oid, 'pg_proc') as note,
                coalesce((select array_agg(case when a.grantee = 0 then 'public' else quote_ident(r.rolname) end)
                            from aclexplode(p.proacl) a
                            left join pg_roles r on r.oid = a.grantee
                           where a.privilege_type = 'EXECUTE'), '{}') as runners,
                p.proacl is null as default_acl
           from pg_proc p
          where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.proname like 'costing\\_%'`,
    )
    return async () => {
        for (const { sig, def, note, runners, default_acl } of rows) {
            try {
                await sql.query(def)
            } catch (error) {
                // 42P13: the replayed migration changed what the function returns, which create or replace
                // cannot undo. Drop it and make it again, with the same comment and the same callers.
                if (error.code !== "42P13") throw error
                await sql.query(`drop function ${sig}`)
                await sql.query(def)
                if (note !== null) await sql.query(`comment on function ${sig} is ${quoteLiteral(note)}`)
                if (!default_acl) {
                    await sql.query(`revoke all on function ${sig} from public, anon, authenticated, service_role`)
                    for (const runner of runners) await sql.query(`grant execute on function ${sig} to ${runner}`)
                }
            }
        }
    }
}

function quoteLiteral(text) {
    return `'${text.replace(/'/g, "''")}'`
}
