/**
 * Since #1529 people may no longer call a module's decision functions (decide_overtime_request, undo_sil_leave_decision
 * and the rest): the approval engine calls them, as the signed-in person, when that person answers. The tests of those
 * functions' own rules (who may decide, hours, balances, stale answers) call them the same way through this caller: as
 * the person, from inside the engine (approval.engine on, so Observe stands aside as it does for the engine's own writes).
 *
 * engineCaller(who).rpc(name, args) answers like a supabase-js client: { data, error } with error.code and error.message.
 */
import { ids } from "./cast.js"
import { sql } from "./stack.js"

export function engineCaller(who) {
    return {
        async rpc(name, args = {}) {
            if (!/^[a-z_]+$/.test(name)) throw new Error(`engineCaller: bad function name ${name}`)
            const keys = Object.keys(args)
            for (const k of keys) if (!/^p_[a-z_]+$/.test(k)) throw new Error(`engineCaller: bad argument name ${k}`)
            const named = keys.map((k, i) => `${k} => $${i + 1}`).join(", ")
            const c = await sql().connect()
            try {
                await c.query("begin")
                await c.query(
                    "select set_config('request.jwt.claims', $1, true), set_config('approval.engine', 'on', true)",
                    [JSON.stringify({ sub: ids[who], role: "authenticated" })],
                )
                const { rows } = await c.query(`select to_jsonb(public.${name}(${named})) as data`, keys.map((k) => args[k]))
                await c.query("commit")
                return { data: rows[0]?.data ?? null, error: null }
            } catch (e) {
                await c.query("rollback").catch(() => {})
                return { data: null, error: { code: e.code, message: e.message } }
            } finally {
                c.release()
            }
        },
    }
}
