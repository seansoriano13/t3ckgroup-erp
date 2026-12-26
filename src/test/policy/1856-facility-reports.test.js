/**
 * #1856 (spec #782): reporting an area that needs cleaning.
 *
 *   any active employee reports any area, with an optional note and photos; a second report joins
 *   only Facilities staff close it, and a tick closes it too; undoing that tick opens it again
 *   the staff are told once of a new report, the people on it once when it closes
 *   a person takes back their own report only; nobody writes the tables
 *   photos sit in the sender's own folder of the private facility-photos bucket
 *
 * Rooms here are invented.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded, castEmail } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const BUCKET = "facility-photos"
const rows = async (text, params) => (await sql().query(text, params)).rows
let groupId
let today
let roomA

const rpc = async (who, name, args) => {
    const client = who === "anon" ? anonymousClient() : await clientFor(who)
    const { data, error } = await client.rpc(name, args)
    if (error) return { ok: false, code: error.code, message: error.message }
    return { ok: true, data }
}
const report = (who, area = roomA, note = null, photos = null) => rpc(who, "facilities_report", { p_area: area, p_note: note, p_photos: photos })
const close = (who, id, photos = null, date = today) => rpc(who, "facilities_close_report", { p_report: id, p_date: date, p_after_photos: photos })
const takeBack = (who, id) => rpc(who, "facilities_take_back_report", { p_report: id })
const tick = (who, area = roomA) => rpc(who, "facilities_tick", { p_area: area, p_date: today })
const untick = (who, area = roomA) => rpc(who, "facilities_untick", { p_area: area, p_date: today })

/** Runs statements signed in as one person, in a transaction: the storage rules with no storage service. */
async function asPerson(who, work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local role authenticated")
        await client.query("select set_config('request.jwt.claims', $1, true)", [
            JSON.stringify({ sub: ids[who], email: castEmail(who), role: "authenticated" }),
        ])
        const out = await work(client)
        await client.query("commit")
        return out
    } catch (error) {
        await client.query("rollback")
        return { code: error.code, message: error.message }
    } finally {
        client.release()
    }
}
const put = (who, name, bucket = BUCKET) =>
    asPerson(who, async (client) => ({ rows: (await client.query("insert into storage.objects (bucket_id, name) values ($1, $2)", [bucket, name])).rowCount }))
/** A photo `who` has uploaded, as the app hands it to a function. */
async function photo(who, name = "room.jpg") {
    const path = `${ids[who]}/${crypto.randomUUID()}-${name}`
    expect(await put(who, path)).toEqual({ rows: 1 })
    return { path, name }
}

const openReports = (area = roomA) => rows(`select id, status from public.facility_reports where area_id = $1 and status = 'open'`, [area])
const theReport = async (id) => (await rows(`select status, closed_by, closed_how, closed_at, after_photos from public.facility_reports where id = $1`, [id]))[0]
const people = (id) =>
    rows(`select employee_id, note, photos, taken_back_at from public.facility_report_people where report_id = $1 order by created_at`, [id])
const history = async (area = roomA) =>
    (await rows(`select kind, actor_id, detail from public.facility_events where area_id = $1 and kind <> 'area_added' order by created_at`, [area]))
const kinds = async (area) => (await history(area)).map((e) => e.kind)
const notices = async (type, area = roomA) =>
    (await rows(`select recipient_id from public.notifications where type = $1 and reference_id = $2 order by recipient_id`, [type, area])).map((n) => n.recipient_id)

async function cleanUp() {
    const mine = `select id from public.facility_areas where name like 'Test %'`
    await sql().query(`delete from public.notifications where type like 'FACILITY_%' and reference_id in (select id::text from public.facility_areas where name like 'Test %')`)
    await sql().query(`delete from public.facility_events where area_id in (${mine})`)
    await sql().query(`delete from public.facility_areas where name like 'Test %'`)
}

const STAFF = ["logistics", "warehouse"]

beforeAll(async () => {
    await ensureCastLoaded()
    await cleanUp()
    const { data } = await serviceClient().from("access_groups").select("id").eq("key", "facilities").single()
    groupId = data.id
    for (const who of STAFF) expect((await rpc("hr", "access_add_member", { p_employee: ids[who], p_group: groupId })).ok).toBe(true)
    today = (await rpc("ordinary", "facilities_today")).data
})

beforeEach(async () => {
    await cleanUp()
    const made = await rpc("hr", "facility_area_save", { p_id: null, p_name: "Test Room A", p_floor: null, p_weekdays: null, p_map_room: null })
    roomA = made.data
})

afterAll(async () => {
    await cleanUp()
    for (const who of STAFF) await rpc("hr", "access_remove_member", { p_employee: ids[who], p_group: groupId })
})

describe("reporting", () => {
    it("is for any active employee, with no note or photo needed", async () => {
        const made = await report("ordinary")
        expect(made.ok).toBe(true)
        expect(await openReports()).toEqual([{ id: made.data, status: "open" }])
        expect(await people(made.data)).toEqual([{ employee_id: ids.ordinary, note: null, photos: [], taken_back_at: null }])
        expect(await history()).toEqual([{ kind: "reported", actor_id: ids.ordinary, detail: { report_id: made.data, note: null, photos: [] } }])

        for (const who of ["deleted", "anon"]) expect((await report(who)).ok, who).toBe(false)
    })

    it("keeps the note and the photos", async () => {
        const picture = await photo("ordinary")
        const made = await report("ordinary", roomA, "  Coffee on the floor ", [{ ...picture, url: "https://elsewhere.example/x.png" }])
        expect(made.ok).toBe(true)
        expect((await people(made.data))[0]).toMatchObject({ note: "Coffee on the floor", photos: [picture] })
        expect((await history())[0].detail).toEqual({ report_id: made.data, note: "Coffee on the floor", photos: [picture] })
    })

    it("takes an area already ticked today, and one not due today", async () => {
        await tick("logistics")
        expect((await report("ordinary")).ok).toBe(true)
        expect(await openReports()).toHaveLength(1)

        const [{ other }] = await rows(`select (extract(isodow from $1::date)::int % 7) + 1 as other`, [today])
        const notDue = (await rpc("hr", "facility_area_save", { p_id: null, p_name: "Test Studio", p_floor: null, p_weekdays: [other], p_map_room: null })).data
        expect((await report("ordinary", notDue)).ok).toBe(true)
    })

    it("refuses a retired area", async () => {
        await rpc("hr", "facility_area_set_active", { p_id: roomA, p_active: false })
        expect(await report("ordinary")).toMatchObject({ ok: false, message: "That area has been retired." })
    })

    it("tells every Facilities person but the reporter, and only for the first report", async () => {
        await report("logistics")
        expect(await notices("FACILITY_REPORT")).toEqual([ids.warehouse])
        await report("ordinary")
        expect(await notices("FACILITY_REPORT")).toEqual([ids.warehouse])
    })

    it("joins the open report instead of making a second one", async () => {
        const first = await report("ordinary", roomA, "Bin is full")
        const second = await report("outsider", roomA, "Still full")
        expect(second.data).toBe(first.data)
        expect(await openReports()).toHaveLength(1)
        expect((await people(first.data)).map((p) => [p.employee_id, p.note])).toEqual([
            [ids.ordinary, "Bin is full"],
            [ids.outsider, "Still full"],
        ])
        expect(await kinds()).toEqual(["reported", "report_joined"])
    })

    it("adds to the sender's own report, and a press with nothing new changes nothing", async () => {
        const one = await photo("ordinary")
        const two = await photo("ordinary")
        const made = await report("ordinary", roomA, "Bin is full", [one])
        await report("ordinary")
        expect(await kinds()).toEqual(["reported"])
        await report("ordinary", roomA, null, [two])
        expect((await people(made.data))[0]).toMatchObject({ note: "Bin is full", photos: [one, two] })
        expect(await kinds()).toEqual(["reported", "report_joined"])
    })

    it("takes five photos a person at most", async () => {
        const photos = []
        for (let i = 0; i < 6; i++) photos.push(await photo("ordinary"))
        expect(await report("ordinary", roomA, null, photos)).toMatchObject({ ok: false, message: "You can add up to 5 photos." })
        expect((await report("ordinary", roomA, null, photos.slice(0, 5))).ok).toBe(true)
        expect(await report("ordinary", roomA, null, [photos[5]])).toMatchObject({ ok: false, message: "You can add up to 5 photos." })
    })

    it("refuses a photo that is not the sender's own upload in the bucket", async () => {
        const theirs = await photo("outsider")
        const mine = `${ids.ordinary}/${crypto.randomUUID()}-room.jpg`
        const nested = `${ids.ordinary}/x/${crypto.randomUUID()}.jpg`
        await sql().query("insert into storage.objects (bucket_id, name) values ('hr-attachments', $1), ($2, $3)", [mine, BUCKET, nested])
        for (const photos of [[theirs], [{ path: mine }], [{ path: nested }], [{ path: `${ids.ordinary}/never-uploaded.jpg` }], [{ name: "x" }], "x"]) {
            expect(await report("ordinary", roomA, null, photos), JSON.stringify(photos)).toMatchObject({ ok: false, code: "22023" })
        }
        expect(await openReports()).toEqual([])
    })

    it("ends on one open report when two people press at the same moment", async () => {
        const holder = await sql().connect()
        let both
        try {
            await holder.query("begin")
            await holder.query("select 1 from public.facility_areas where id = $1 for no key update", [roomA])
            both = Promise.all([report("ordinary"), report("outsider")])
            await new Promise((done) => setTimeout(done, 400))
            await holder.query("commit")
        } finally {
            holder.release()
        }
        const [a, b] = await both
        expect([a.ok, b.ok]).toEqual([true, true])
        expect(a.data).toBe(b.data)
        expect(await openReports()).toHaveLength(1)
        expect(await people(a.data)).toHaveLength(2)
        expect((await notices("FACILITY_REPORT")).length).toBe(STAFF.length)
    })
})

describe("closing", () => {
    it("is for Facilities staff alone", async () => {
        const made = (await report("ordinary")).data
        for (const who of ["ordinary", "hr", "superAdmin"]) {
            expect(await close(who, made), who).toMatchObject({ ok: false, code: "42501", message: "Only Facilities staff can do this." })
        }
        expect((await close("anon", made)).ok).toBe(false)
        expect(await openReports()).toHaveLength(1)
    })

    it("marks the area clean, keeps the after photo and tells the people on it", async () => {
        const made = (await report("ordinary")).data
        await report("outsider")
        await report("logistics")
        const after = await photo("logistics", "after.jpg")
        expect((await close("logistics", made, [after])).ok).toBe(true)

        expect(await theReport(made)).toMatchObject({ status: "closed", closed_by: ids.logistics, closed_how: "button", after_photos: [after] })
        expect(await rows(`select status, done_by from public.facility_area_days where area_id = $1`, [roomA])).toEqual([{ status: "clean", done_by: ids.logistics }])
        expect(await notices("FACILITY_REPORT_DONE")).toEqual([ids.ordinary, ids.outsider].sort())
        const closing = (await history()).find((e) => e.kind === "report_closed")
        expect(closing).toMatchObject({ actor_id: ids.logistics, detail: { report_id: made, how: "button", photos: [after] } })
        expect(await close("logistics", made)).toMatchObject({ ok: false, message: "That report is already closed. Refresh the page." })
    })

    it("needs no after photo, takes only the closer's own, and works on a ticked area", async () => {
        await tick("logistics")
        const made = (await report("ordinary")).data
        expect(await close("logistics", made, [await photo("warehouse")])).toMatchObject({ ok: false, code: "22023" })
        expect((await close("warehouse", made)).ok).toBe(true)
        expect(await theReport(made)).toMatchObject({ status: "closed", closed_by: ids.warehouse, after_photos: [] })
    })

    it("is only for today in Manila", async () => {
        const made = (await report("ordinary")).data
        const [{ yesterday }] = await rows(`select ($1::date - 1)::text as yesterday`, [today])
        expect(await close("logistics", made, null, yesterday)).toMatchObject({ ok: false, message: "The day has changed. Refresh the page." })
    })

    it("stays Needs cleaning into the next day", async () => {
        const made = (await report("ordinary")).data
        await sql().query(`update public.facility_reports set created_at = created_at - interval '2 days' where id = $1`, [made])
        expect(await openReports()).toEqual([{ id: made, status: "open" }])
    })

    it("happens by a tick, and undoing that tick opens it again without telling anyone twice", async () => {
        const made = (await report("ordinary")).data
        await tick("logistics")
        expect(await theReport(made)).toMatchObject({ status: "closed", closed_by: ids.logistics, closed_how: "tick" })
        expect(await notices("FACILITY_REPORT_DONE")).toEqual([ids.ordinary])

        await untick("logistics")
        expect(await theReport(made)).toMatchObject({ status: "open", closed_by: null, closed_how: null, closed_at: null })
        await tick("warehouse")
        expect(await theReport(made)).toMatchObject({ status: "closed", closed_by: ids.warehouse })
        expect(await notices("FACILITY_REPORT_DONE")).toEqual([ids.ordinary])
        expect((await kinds()).filter((k) => k.startsWith("report"))).toEqual(["reported", "report_closed", "report_reopened", "report_closed"])
    })

    it("is not undone by unticking when it was closed with the button, or when a newer report is open", async () => {
        const first = (await report("ordinary")).data
        await close("logistics", first)
        await untick("logistics")
        expect((await theReport(first)).status).toBe("closed")

        const second = (await report("ordinary")).data
        await tick("logistics")
        const third = (await report("outsider")).data
        await untick("logistics")
        expect((await theReport(second)).status).toBe("closed")
        expect(await openReports()).toEqual([{ id: third, status: "open" }])
    })
})

describe("taking a report back", () => {
    it("is for the person who reported, and ends it when nobody is left", async () => {
        const made = (await report("ordinary")).data
        await report("outsider")
        for (const who of ["logistics", "hr", "superAdmin"]) {
            expect(await takeBack(who, made), who).toMatchObject({ ok: false, code: "42501", message: "Only the person who reported can take it back." })
        }
        expect((await takeBack("ordinary", made)).ok).toBe(true)
        expect((await takeBack("ordinary", made)).ok).toBe(true)
        expect((await people(made)).map((p) => [p.employee_id, p.taken_back_at === null])).toEqual([
            [ids.ordinary, false],
            [ids.outsider, true],
        ])
        expect((await theReport(made)).status).toBe("open")

        expect((await takeBack("outsider", made)).ok).toBe(true)
        expect((await theReport(made)).status).toBe("taken_back")
        expect((await history()).filter((e) => e.kind === "report_taken_back").map((e) => [e.actor_id, e.detail.ended])).toEqual([
            [ids.ordinary, false],
            [ids.outsider, true],
        ])
        expect(await notices("FACILITY_REPORT_DONE")).toEqual([])
    })

    it("leaves out of the news whoever took theirs back", async () => {
        const made = (await report("ordinary")).data
        await report("outsider")
        await takeBack("ordinary", made)
        await close("logistics", made)
        expect(await notices("FACILITY_REPORT_DONE")).toEqual([ids.outsider])
        expect(await takeBack("outsider", made)).toMatchObject({ ok: false, message: "That report is already closed." })
    })
})

describe("the tables and the photos", () => {
    it("are read by every active employee and written by the functions only", async () => {
        const made = (await report("ordinary")).data
        for (const table of ["facility_reports", "facility_report_people"]) {
            const read = async (client) => (await client.from(table).select("*")).data ?? []
            expect((await read(await clientFor("outsider"))).length, table).toBeGreaterThan(0)
            expect(await read(await clientFor("deleted")), table).toEqual([])
            expect(await read(anonymousClient()), table).toEqual([])
        }
        const client = await clientFor("superAdmin")
        const refused = [
            client.from("facility_reports").insert({ area_id: roomA }),
            client.from("facility_reports").update({ status: "closed" }).eq("id", made),
            client.from("facility_reports").delete().eq("id", made),
            client.from("facility_report_people").insert({ report_id: made, employee_id: ids.superAdmin }),
            client.from("facility_report_people").delete().eq("report_id", made),
        ]
        for (const attempt of refused) expect((await attempt).error?.code).toBe("42501")
    })

    it("sit in a private bucket of small images, each person adding to their own folder only", async () => {
        const [bucket] = await rows(`select public, file_size_limit::int as size, allowed_mime_types as types from storage.buckets where id = $1`, [BUCKET])
        expect(bucket).toMatchObject({ public: false, size: 10 * 1024 * 1024 })
        expect(bucket.types.every((t) => t.startsWith("image/"))).toBe(true)

        const mine = await photo("ordinary")
        for (const name of [`${ids.outsider}/a.jpg`, `a.jpg`, `${ids.ordinary}/x/a.jpg`]) {
            expect((await put("ordinary", name)).code, name).toBe("42501")
        }
        const seen = (who) => asPerson(who, async (c) => (await c.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [BUCKET, mine.path])).rowCount)
        expect(await seen("outsider")).toBe(1)
        expect(await seen("deleted")).toBe(0)
        for (const statement of ["update storage.objects set name = name where name = $1", "delete from storage.objects where name = $1"]) {
            const result = await asPerson("ordinary", async (c) => {
                await c.query("select set_config('storage.allow_delete_query', 'true', true)")
                return { rows: (await c.query(statement, [mine.path])).rowCount }
            })
            expect(result.rows ?? 0).toBe(0)
        }
    })
})
