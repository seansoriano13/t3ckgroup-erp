/**
 * A request that stops waiting is announced to the approvals lists already on screen, by id only.
 * 20270204110000_approvals_leave_open_lists.sql
 *
 * The local stack may run without Realtime, so realtime.send is watched from inside a transaction that is undone.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import pg from "pg"
import { ensureCastLoaded, ids } from "./support/cast.js"
import { closeSql } from "./support/stack.js"

const ADMIN_DB_URL = "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres"
const RECORD = "99999999-9999-4999-8999-999999999999"

/** Runs `changes` against one waiting approval and returns what was announced. */
const announcedBy = async (...changes) => {
    const db = new pg.Client({ connectionString: ADMIN_DB_URL })
    await db.connect()
    try {
        await db.query("begin")
        await db.query("create temp table announced (payload jsonb, topic text, private boolean) on commit drop")
        await db.query("grant all on announced to public")
        await db.query(`create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true)
            returns void language plpgsql as $f$ begin insert into pg_temp.announced values ($1, $3, $4); end $f$`)
        const { rows } = await db.query(
            `insert into public.approvals (type_key, record_id, state, steps, opened_by) values ('overtime', $1, 'waiting', '[]', $2) returning id`,
            [RECORD, ids.ordinary],
        )
        for (const set of changes) await db.query(`update public.approvals set ${set} where id = $1`, [rows[0].id])
        const heard = (await db.query("select * from announced where topic = 'approvals-changes'")).rows
        return heard.map((h) => ({ ...h, payload: h.payload.id === rows[0].id ? { ...h.payload, id: "the approval" } : h.payload }))
    } finally {
        await db.query("rollback")
        await db.end()
    }
}

beforeAll(ensureCastLoaded)
afterAll(closeSql)

describe("approvals announce when they stop waiting", () => {
    const once = [{ payload: { id: "the approval" }, topic: "approvals-changes", private: true }]

    it("announces a withdrawn request, by its id and nothing else", async () => {
        expect(await announcedBy("state = 'cancelled', closed_at = now()")).toEqual(once)
    })

    it("announces a move to the next step", async () => {
        expect(await announcedBy("current_step = 2")).toEqual(once)
    })

    it("says nothing for a new request, or a write that changes neither", async () => {
        expect(await announcedBy("state = 'waiting', current_step = 1")).toEqual([])
    })
})
