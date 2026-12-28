/**
 * #1854 (spec #782): the Facilities areas, their days and their history.
 *
 *   every active employee reads; nobody writes the tables directly
 *   only the Facilities right ticks, and only for today in Manila
 *   a tick says who and when; undo returns the area to Not yet and keeps the history
 *   HR and Super Admins add, change, reorder and retire areas
 *   the Access Group starts with the Facilities Management people
 *
 * Rooms here are invented.
 */
import fs from "node:fs"
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const MIGRATION = "supabase/migrations/20270201090000_1854_facilities.sql"
const rows = async (text, params) => (await sql().query(text, params)).rows
let groupId
let today
let roomA
let roomB

const rpc = async (who, name, args) => {
    const client = who === "anon" ? anonymousClient() : await clientFor(who)
    const { data, error } = await client.rpc(name, args)
    if (error) return { ok: false, code: error.code, message: error.message }
    return { ok: true, data }
}
/** Areas are saved by HR unless a test says who. */
const save = (args, who = "hr") =>
    rpc(who, "facility_area_save", { p_id: null, p_name: "", p_floor: null, p_weekdays: null, p_map_room: null, ...args })
const tick = (who, area, date = today) => rpc(who, "facilities_tick", { p_area: area, p_date: date })
const untick = (who, area, date = today) => rpc(who, "facilities_untick", { p_area: area, p_date: date })

const day = async (area, date = today) =>
    (await rows(`select status, done_by, done_at, skip_reason from public.facility_area_days where area_id = $1 and work_date = $2`, [area, date]))[0]
/** The area's history as an ordinary employee reads it, oldest first. */
const history = async (area) => {
    const { data, error } = await (await clientFor("ordinary"))
        .from("facility_events")
        .select("kind, actor_id, work_date, detail, created_at")
        .eq("area_id", area)
        .order("created_at")
    if (error) throw new Error(error.message)
    return data
}

async function cleanUp() {
    const mine = `select id from public.facility_areas where name like 'Test %'`
    await sql().query(`delete from public.facility_events where area_id in (${mine}) or kind = 'areas_reordered'`)
    await sql().query(`delete from public.facility_areas where name like 'Test %'`)
}

beforeAll(async () => {
    await ensureCastLoaded()
    await cleanUp()
    const { data } = await serviceClient().from("access_groups").select("id").eq("key", "facilities").single()
    groupId = data.id
    // `logistics` is the Facilities person here: a plain employee with no other access.
    expect((await rpc("hr", "access_add_member", { p_employee: ids.logistics, p_group: groupId })).ok).toBe(true)
    today = (await rpc("ordinary", "facilities_today")).data
})

beforeEach(async () => {
    await cleanUp()
    roomA = (await save({ p_name: "Test Room A" })).data
    roomB = (await save({ p_name: "Test Room B" })).data
})

afterAll(async () => {
    await cleanUp()
    await rpc("hr", "access_remove_member", { p_employee: ids.logistics, p_group: groupId })
})

describe("the Facilities right", () => {
    it("is one level, given by the Facilities Access Group, which HR may give", async () => {
        const [right] = await rows(`select label, has_view from public.access_rights where key = 'facilities'`)
        expect(right).toEqual({ label: "Facilities", has_view: false })
        const given = await rows(`select right_key, level from public.access_group_rights where group_id = $1`, [groupId])
        expect(given).toEqual([{ right_key: "facilities", level: "full" }])

        expect((await rpc("logistics", "has_access", { p_right: "facilities" })).data).toBe(true)
        expect((await rpc("logistics", "my_access")).data).toMatchObject({ facilities: "full" })
        // A Super Admin holds it only through the group.
        expect((await rpc("superAdmin", "has_access", { p_right: "facilities" })).data).toBe(false)
    })

    it("starts with the active Facilities Management people, and a second run of the file adds nobody back", async () => {
        const client = await sql().connect()
        try {
            await client.query("begin")
            await client.query(`delete from public.access_group_members where group_id = $1`, [groupId])
            await client.query(`delete from public.access_group_rights where group_id = $1`, [groupId])
            await client.query(`delete from public.access_groups where id = $1`, [groupId])
            await client.query(`update public.employees set sub_department = 'FACILITIES MGMT' where id = any($1::uuid[])`, [[ids.warehouse, ids.deleted]])
            const members = async () =>
                (await client.query(
                    `select m.employee_id from public.access_group_members m
                       join public.access_groups g on g.id = m.group_id
                      where g.key = 'facilities' and m.employee_id = any($1::uuid[])`,
                    [[ids.warehouse, ids.deleted, ids.ordinary]],
                )).rows.map((r) => r.employee_id)

            await client.query(fs.readFileSync(MIGRATION, "utf8"))
            expect(await members()).toEqual([ids.warehouse])

            await client.query(`delete from public.access_group_members where employee_id = $1`, [ids.warehouse])
            await client.query(fs.readFileSync(MIGRATION, "utf8"))
            expect(await members()).toEqual([])
        } finally {
            await client.query("rollback")
            client.release()
        }
    })
})

describe("the areas the spec names", () => {
    it("are there from the start, with no floor yet", async () => {
        const seeded = await rows(`select name, floor, weekdays, active from public.facility_areas where name not like 'Test %' order by sort_order`)
        expect(seeded.map((a) => a.name)).toEqual([
            "Admin office", "Sales office", "Reception", "Conference Room", "TCA office", "Studio", "Stock room",
            "Comfort rooms", "Elevator", "Railings", "Floors and stairs to the ground floor",
        ])
        expect(seeded.every((a) => a.floor === null && a.weekdays === null && a.active)).toBe(true)
    })
})

describe("reading", () => {
    it("is for every active employee, and nobody else", async () => {
        await tick("logistics", roomA)
        for (const table of ["facility_areas", "facility_area_days", "facility_events"]) {
            const read = async (client) => (await client.from(table).select("*")).data ?? []
            expect((await read(await clientFor("ordinary"))).length, table).toBeGreaterThan(0)
            expect(await read(await clientFor("deleted")), table).toEqual([])
            expect(await read(anonymousClient()), table).toEqual([])
        }
    })

    it("is all anyone does to the tables: writes go through the functions", async () => {
        const client = await clientFor("superAdmin")
        const refused = [
            client.from("facility_areas").insert({ name: "Test Room X" }),
            client.from("facility_areas").update({ name: "Test Room X" }).eq("id", roomA),
            client.from("facility_areas").delete().eq("id", roomA),
            client.from("facility_area_days").insert({ area_id: roomA, work_date: today, status: "clean" }),
            client.from("facility_events").insert({ area_id: roomA, kind: "ticked" }),
            client.from("facility_events").delete().eq("area_id", roomA),
        ]
        for (const attempt of refused) expect((await attempt).error?.code).toBe("42501")
    })
})

describe("ticking", () => {
    it("is for the Facilities right alone", async () => {
        for (const who of ["ordinary", "hr", "superAdmin"]) {
            for (const answer of [await tick(who, roomA), await untick(who, roomA)]) {
                expect(answer, who).toMatchObject({ ok: false, code: "42501", message: "Only Facilities staff can do this." })
            }
        }
        expect((await tick("anon", roomA)).ok).toBe(false)
        expect(await day(roomA)).toBeUndefined()
        expect((await tick("logistics", roomA)).ok).toBe(true)
    })

    it("records who and when, and keeps the first person", async () => {
        const before = Date.now() - 5_000
        await tick("logistics", roomA)
        const first = await day(roomA)
        expect(first).toMatchObject({ status: "clean", done_by: ids.logistics, skip_reason: null })
        expect(first.done_at.getTime()).toBeGreaterThan(before)

        expect((await tick("logistics", roomA)).ok).toBe(true)
        expect((await day(roomA)).done_at).toEqual(first.done_at)
        expect((await history(roomA)).map((e) => e.kind)).toEqual(["area_added", "ticked"])
        expect((await history(roomA))[1]).toMatchObject({ actor_id: ids.logistics, work_date: today, detail: { from: "not_yet", to: "clean" } })
    })

    it("can be undone: the area is Not yet again and the history stays", async () => {
        await tick("logistics", roomA)
        expect((await untick("logistics", roomA)).ok).toBe(true)
        expect(await day(roomA)).toBeUndefined()
        // Undoing what is not there is quiet.
        expect((await untick("logistics", roomA)).ok).toBe(true)

        const lines = await history(roomA)
        expect(lines.map((e) => e.kind)).toEqual(["area_added", "ticked", "unticked"])
        expect(lines[2].detail).toMatchObject({ from: "clean", to: "not_yet", done_by: ids.logistics })
    })

    it("turns a skipped area into a clean one", async () => {
        await sql().query(
            `insert into public.facility_area_days (area_id, work_date, status, done_by, skip_reason) values ($1, $2, 'skipped', $3, 'In use')`,
            [roomA, today, ids.ordinary],
        )
        await tick("logistics", roomA)
        expect(await day(roomA)).toMatchObject({ status: "clean", done_by: ids.logistics, skip_reason: null })
        expect((await history(roomA)).at(-1).detail).toEqual({ from: "skipped", to: "clean" })
    })

    it("is only for today in Manila, so a page left open overnight cannot tick the new day", async () => {
        const [{ manila }] = await rows(`select to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD') as manila`)
        expect(today).toBe(manila)
        const [{ yesterday, tomorrow }] = await rows(`select ($1::date - 1)::text as yesterday, ($1::date + 1)::text as tomorrow`, [today])

        await tick("logistics", roomA)
        for (const date of [yesterday, tomorrow]) {
            for (const answer of [await tick("logistics", roomA, date), await untick("logistics", roomA, date)]) {
                expect(answer).toMatchObject({ ok: false, message: "The day has changed. Refresh the page." })
            }
        }
        expect(await day(roomA)).toMatchObject({ status: "clean" })
    })

    it("leaves every other day as it was, so a new day starts empty", async () => {
        const [{ yesterday }] = await rows(`select ($1::date - 1)::text as yesterday`, [today])
        await sql().query(
            `insert into public.facility_area_days (area_id, work_date, status, done_by) values ($1, $2, 'clean', $3)`,
            [roomA, yesterday, ids.logistics],
        )
        expect(await day(roomA)).toBeUndefined()
        await tick("logistics", roomA)
        await untick("logistics", roomA)
        expect(await day(roomA, yesterday)).toMatchObject({ status: "clean" })
    })

    it("takes an area that is not due today, but not a retired one", async () => {
        const [{ other }] = await rows(`select (extract(isodow from $1::date)::int % 7) + 1 as other`, [today])
        const notDue = (await save({ p_name: "Test Studio", p_weekdays: [other] })).data
        expect((await tick("logistics", notDue)).ok).toBe(true)

        await rpc("hr", "facility_area_set_active", { p_id: roomB, p_active: false })
        expect(await tick("logistics", roomB)).toMatchObject({ ok: false, message: "That area has been retired." })
    })
})

describe("setting up areas", () => {
    it("is for HR and Super Admins", async () => {
        for (const who of ["ordinary", "logistics"]) {
            const answers = [
                await save({ p_name: "Test Room C" }, who),
                await rpc(who, "facility_area_set_active", { p_id: roomA, p_active: false }),
                await rpc(who, "facility_areas_reorder", { p_ids: [roomB, roomA] }),
            ]
            for (const answer of answers) expect(answer, who).toMatchObject({ ok: false, code: "42501" })
        }
        expect((await save({ p_name: "Test Room C" }, "superAdmin")).ok).toBe(true)
        expect((await save({ p_name: "Test Room D" }, "hr")).ok).toBe(true)
    })

    it("adds at the end, with a floor and a schedule, and a history line", async () => {
        const id = (await save({ p_name: "  Test Room C ", p_floor: 3, p_weekdays: [5, 1, 1] })).data
        const [area] = await rows(`select name, floor, weekdays, sort_order, active from public.facility_areas where id = $1`, [id])
        const [{ last }] = await rows(`select max(sort_order) as last from public.facility_areas`)
        expect(area).toMatchObject({ name: "Test Room C", floor: 3, weekdays: [1, 5], active: true, sort_order: last })
        expect((await history(id)).map((e) => [e.kind, e.actor_id, e.detail])).toEqual([
            ["area_added", ids.hr, { name: "Test Room C", floor: 3, weekdays: [1, 5] }],
        ])
    })

    it("writes old and new for a change, and nothing when nothing changed", async () => {
        await save({ p_id: roomA, p_name: "Test Room One", p_floor: 2, p_weekdays: [1] })
        await save({ p_id: roomA, p_name: "Test Room One", p_floor: 2, p_weekdays: [1] })
        const lines = await history(roomA)
        expect(lines.map((e) => e.kind)).toEqual(["area_added", "area_changed"])
        expect(lines[1].detail).toEqual({
            name: { from: "Test Room A", to: "Test Room One" },
            floor: { from: null, to: 2 },
            weekdays: { from: null, to: [1] },
        })
    })

    it("refuses a bad name, floor or schedule, and a name already on that floor", async () => {
        expect(await save({ p_name: "  " })).toMatchObject({ message: "Give the area a name." })
        expect(await save({ p_name: "Test Room C", p_floor: 51 })).toMatchObject({ ok: false, code: "22023" })
        expect(await save({ p_name: "Test Room C", p_weekdays: [] })).toMatchObject({ message: "Choose at least one weekday." })
        expect(await save({ p_name: "Test Room C", p_weekdays: [8] })).toMatchObject({ ok: false, code: "22023" })
        expect(await save({ p_name: "test room a" })).toMatchObject({ ok: false, code: "23505" })
        expect((await save({ p_name: "Test Room A", p_floor: 2 })).ok).toBe(true)
    })

    it("retires and restores an area, which keeps its history", async () => {
        await tick("logistics", roomA)
        const set = (on) => rpc("hr", "facility_area_set_active", { p_id: roomA, p_active: on })
        await set(false)
        await set(false)
        const [retired] = await rows(`select active, retired_at from public.facility_areas where id = $1`, [roomA])
        expect(retired.active).toBe(false)
        expect(retired.retired_at).not.toBeNull()
        expect(await day(roomA)).toMatchObject({ status: "clean" })

        await set(true)
        const [back] = await rows(`select active, retired_at from public.facility_areas where id = $1`, [roomA])
        expect(back).toEqual({ active: true, retired_at: null })
        expect((await history(roomA)).map((e) => e.kind)).toEqual(["area_added", "ticked", "area_retired", "area_restored"])
    })

    it("reorders them, with one history line", async () => {
        const all = async () => (await rows(`select id, name from public.facility_areas order by sort_order, name`))
        const before = await all()
        const order = [roomB, roomA, ...before.map((a) => a.id).filter((id) => id !== roomA && id !== roomB)]
        const reorder = () => rpc("hr", "facility_areas_reorder", { p_ids: order })
        expect((await reorder()).ok).toBe(true)
        expect((await reorder()).ok).toBe(true)
        expect((await all()).map((a) => a.id)).toEqual(order)

        const lines = await rows(`select actor_id, detail from public.facility_events where kind = 'areas_reordered'`)
        expect(lines).toHaveLength(1)
        expect(lines[0].actor_id).toBe(ids.hr)
        expect(lines[0].detail.from).toEqual(before.map((a) => a.name))
        expect(lines[0].detail.to.slice(0, 2)).toEqual(["Test Room B", "Test Room A"])

        // Put the starting order back.
        await rpc("hr", "facility_areas_reorder", { p_ids: before.map((a) => a.id) })
    })
})
