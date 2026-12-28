/**
 * The Repair list (#2011, spec #2009).
 *
 *   - A line rated NA adds its item by itself, once. Changing the rating to good leaves it open and marks it.
 *   - Lines already rated NA are added by the migration, once.
 *   - Closing takes one of four outcomes and one line on what was done.
 *   - Purchasing, Finance and Logistics access, Super Admins and the Warehouse and Technical lists read;
 *     all of them but Finance and View only write. Everyone else is refused both.
 *   - An SOR's own people see its open items through repairs_for_sor.
 *   - Every change leaves a history line, and the history can't be changed.
 *
 * `outsider` holds Purchasing at Full, `ordinary` Purchasing at View only, `checkByTwo` Logistics,
 * `warehouse` and `technical` are on their Transmittal lists.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor as insertSor } from "./support/rows.js"
import { purgeFixtureTransmittals } from "./support/transmittals.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const ok = async (promise, label = "call") => {
    const { data, error } = await promise
    if (error) throw new Error(`${label}: ${error.message}`)
    return data
}
const query = async (text, values) => (await sql().query(text, values)).rows
const sors = []
const makeSor = async (fields) => {
    const id = await insertSor(fields)
    sors.push(id)
    return id
}

const MIGRATION = readFileSync("supabase/migrations/20270205210000_2011_repair_list.sql", "utf8")
const HEADER = { origin: "purchasing", check_warehouse: true, check_technical: true, priority: "high", entity: "T3ck Trading" }
const typed = (over = {}) => ({ kind: "typed", description: "Winch", unit: "Unit", quantity: 1, ...over })
const WRITERS = ["outsider", "checkByTwo", "superAdmin", "warehouse", "technical"]
const READERS = [...WRITERS, "finance", "ordinary"]
const STRANGERS = ["dealOwner", "stageParticipant", "hr"]

let sor
let viewGroup

async function raise(lines = [typed()], submit = true) {
    const made = await ok(rpc("warehouse", "transmittal_create", { p_fields: HEADER, p_product_ids: [], p_reference_ids: [], p_lines: lines }), "raise")
    if (submit) await ok(rpc("warehouse", "transmittal_submit", { p_transmittal_id: made.id }), "submit")
    return made.id
}
const linesOf = async (slip) => query("select * from public.transmittal_lines where transmittal_id = $1 order by position", [slip])
const rate = (slip, line, rating, remark = "Cracked housing", who = "warehouse") =>
    ok(rpc(who, "transmittal_rate", { p_transmittal_id: slip, p_line_ratings: [{ line_id: line, rating, remark }] }), "rate")
const itemsOf = async (slip) => query("select * from public.repairs where transmittal_id = $1", [slip])
const eventsOf = async (repair) => query("select * from public.repair_events where repair_id = $1 order by created_at", [repair])
const kindsOf = async (repair) => (await eventsOf(repair)).map((e) => e.kind)

/** A submitted slip whose one line the Warehouse rated NA, and the item it made. */
async function naSlip(over) {
    const slip = await raise([typed(over)])
    const [line] = await linesOf(slip)
    await rate(slip, line.id, "na")
    const [item] = await itemsOf(slip)
    return { slip, line, item }
}
const close = (who, id, state = "fixed", note = "Replaced the seal") => rpc(who, "repair_close", { p_id: id, p_state: state, p_note: note })
const addByHand = (who, over = {}) => rpc(who, "repair_add", { p_product: "Radio", p_fault: "No sound", ...over })

beforeAll(async () => {
    await ensureCastLoaded()
    await ok(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchaser")
    const [logistics] = await query("select id from public.access_groups where key = 'logistics'")
    await ok(rpc("superAdmin", "access_add_member", { p_employee: ids.checkByTwo, p_group: logistics.id }), "logistics")
    await query("delete from public.access_groups where name = '2011 purchasing view'")
    ;[{ id: viewGroup }] = await query("insert into public.access_groups (name) values ('2011 purchasing view') returning id")
    await query("insert into public.access_group_rights (group_id, right_key, level) values ($1, 'purchasing', 'view')", [viewGroup])
    await query("insert into public.access_group_members (group_id, employee_id) values ($1, $2)", [viewGroup, ids.ordinary])
    for (const [list_key, who] of [["transmittal_warehouse", "warehouse"], ["transmittal_technical", "technical"]]) {
        await ok(svc().from("ipas_signer_lists").upsert({ list_key, employee_id: ids[who] }, { onConflict: "list_key,employee_id" }))
    }
    sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
})

afterAll(async () => {
    await query("delete from public.notifications where type = 'REPAIR_HANDED_OVER'")
    await svc().from("ipas_signer_lists").delete().in("list_key", ["transmittal_warehouse", "transmittal_technical"]).in("employee_id", [ids.warehouse, ids.technical])
    await purgeFixtureTransmittals("%@policy.fixture")
    await query("delete from public.sales_opportunities where id = any($1::uuid[])", [sors])
    await query("delete from public.access_groups where id = $1", [viewGroup])
    const [logistics] = await query("select id from public.access_groups where key = 'logistics'")
    await rpc("superAdmin", "access_remove_member", { p_employee: ids.checkByTwo, p_group: logistics.id })
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("fed by the Transmittal", () => {
    it("adds a line rated NA by itself, once, with a history line", async () => {
        const { slip, line, item } = await naSlip({ quantity: 2, opportunity_id: sor })
        expect(item).toMatchObject({ product: "Winch", state: "open", fault: "Warehouse: Cracked housing", opportunity_id: sor, transmittal_line_id: line.id })
        expect(Number(item.quantity)).toBe(2)
        await rate(slip, line.id, "na")
        expect(await itemsOf(slip)).toHaveLength(1)
        expect(await kindsOf(item.id)).toEqual(["added"])
        expect((await eventsOf(item.id))[0].actor_id).toBe(ids.warehouse)
    })

    it("adds nothing for a line rated good", async () => {
        const slip = await raise()
        const [line] = await linesOf(slip)
        await rate(slip, line.id, "gc", null)
        expect(await itemsOf(slip)).toHaveLength(0)
    })

    it("puts a new remark, or the other side's NA, on the same item", async () => {
        const { slip, line, item } = await naSlip()
        await rate(slip, line.id, "na", "Cable cut")
        const [now] = await itemsOf(slip)
        expect(now).toMatchObject({ id: item.id, fault: "Warehouse: Cable cut" })
        const last = (await eventsOf(item.id)).at(-1)
        expect(last).toMatchObject({ kind: "reason_changed", detail: { from: "Warehouse: Cracked housing", to: "Warehouse: Cable cut" } })

        // Technical's rating, set straight on the line: the slip is still with the Warehouse.
        await query("update public.transmittal_lines set tech_rating = 'na', tech_remark = 'Will not power' where id = $1", [line.id])
        const [both] = await itemsOf(slip)
        expect(both.fault).toBe("Warehouse: Cable cut · Technical: Will not power")
    })

    it("keeps the item open and marks it when no side rates the line NA any more", async () => {
        const { slip, line, item } = await naSlip()
        await rate(slip, line.id, "gc", null)
        const [good] = await itemsOf(slip)
        expect(good.state).toBe("open")
        expect(good.rated_good_at).not.toBeNull()
        expect(await kindsOf(item.id)).toEqual(["added", "rated_good"])

        await rate(slip, line.id, "na", "Cracked again")
        const [bad] = await itemsOf(slip)
        expect(bad).toMatchObject({ rated_good_at: null, fault: "Warehouse: Cracked again" })
    })

    it("reopens the same item when the line is rated NA again after it closed", async () => {
        const { slip, line, item } = await naSlip()
        await ok(close("outsider", item.id))
        await rate(slip, line.id, "gc", null)
        expect((await itemsOf(slip))[0].state).toBe("fixed")
        await rate(slip, line.id, "na", "Leaks")
        const items = await itemsOf(slip)
        expect(items).toHaveLength(1)
        expect(items[0]).toMatchObject({ id: item.id, state: "open", closing_note: null, fault: "Warehouse: Leaks" })
        expect((await eventsOf(item.id)).at(-1)).toMatchObject({ kind: "reopened", detail: { was: "fixed", rated_again: true } })
    })

    it("survives an edit of the submitted slip, without reopening a closed item", async () => {
        const slip = await raise([typed(), typed({ description: "Pump" })])
        const [first, second] = await linesOf(slip)
        await rate(slip, first.id, "na")
        await rate(slip, second.id, "na")
        const items = await itemsOf(slip)
        const open = items.find((i) => i.product === "Winch")
        const shut = items.find((i) => i.product === "Pump")
        await ok(close("outsider", shut.id))

        await ok(
            rpc("warehouse", "transmittal_update_draft", {
                p_transmittal_id: slip,
                p_fields: HEADER,
                p_product_ids: [],
                p_reference_ids: [],
                p_lines: [typed({ id: first.id, quantity: 3 }), typed({ id: second.id, description: "Pump" })],
            }),
            "edit",
        )
        const after = await itemsOf(slip)
        expect(after).toHaveLength(2)
        expect(after.find((i) => i.id === open.id)).toMatchObject({ state: "open", transmittal_line_id: first.id })
        expect(Number(after.find((i) => i.id === open.id).quantity)).toBe(3)
        expect(after.find((i) => i.id === shut.id).state).toBe("fixed")
        expect(await kindsOf(open.id)).toEqual(["added", "line_changed"])
        expect(await kindsOf(shut.id)).toEqual(["added", "closed"])
    })

    it("keeps the item of a cancelled slip", async () => {
        const { slip } = await naSlip()
        await ok(rpc("warehouse", "transmittal_cancel", { p_transmittal_id: slip, p_reason: "Wrong slip" }), "cancel")
        expect(await itemsOf(slip)).toHaveLength(1)
    })
})

describe("items rated before this shipped", () => {
    it("are added once by the migration, counting from the rating, and not for cancelled slips", async () => {
        const live = await naSlip()
        const gone = await naSlip()
        await ok(rpc("warehouse", "transmittal_cancel", { p_transmittal_id: gone.slip, p_reason: "Wrong slip" }), "cancel")
        // As the database stood before this shipped: rated lines, no items. Triggers off, as history can't be deleted.
        const client = await sql().connect()
        try {
            await client.query("begin")
            await client.query("set local session_replication_role = replica")
            await client.query("delete from public.repair_events where transmittal_id = any($1::uuid[])", [[live.slip, gone.slip]])
            await client.query("delete from public.repairs where transmittal_id = any($1::uuid[])", [[live.slip, gone.slip]])
            await client.query("commit")
        } finally {
            client.release()
        }
        const [rated] = await query(
            "select min(created_at) as at from public.pms_handoff_events where record_id = $1 and kind = 'rated'",
            [live.slip],
        )

        await sql().query(MIGRATION)
        await sql().query(MIGRATION)

        const items = await itemsOf(live.slip)
        expect(items).toHaveLength(1)
        expect(items[0]).toMatchObject({ fault: "Warehouse: Cracked housing", state: "open" })
        expect(items[0].since.getTime()).toBe(rated.at.getTime())
        expect(await eventsOf(items[0].id)).toMatchObject([{ kind: "added", actor_id: null, detail: { already_rated: true } }])
        expect(await itemsOf(gone.slip)).toHaveLength(0)
    }, 60_000)
})

describe("who reads and who changes it", () => {
    let item
    beforeAll(async () => {
        item = (await naSlip({ opportunity_id: sor })).item
    })

    it.each(READERS)("%s reads the items, their history and the joined list", async (who) => {
        const client = await clientFor(who)
        expect(await ok(client.from("repairs").select("id").eq("id", item.id))).toHaveLength(1)
        expect((await ok(client.from("repair_events").select("id").eq("repair_id", item.id))).length).toBeGreaterThan(0)
        const row = (await ok(client.rpc("repair_list"))).find((r) => r.id === item.id)
        expect(row.transmittal_number).toMatch(/^TG03-/)
        expect(row.sor_project).toContain("[policy-tier]")
    })

    it.each(STRANGERS)("%s reads nothing from the table or the list", async (who) => {
        const client = await clientFor(who)
        expect(await ok(client.from("repairs").select("id").eq("id", item.id))).toHaveLength(0)
        expect(await ok(client.from("repair_events").select("id").eq("repair_id", item.id))).toHaveLength(0)
        expect(await ok(client.rpc("repair_list"))).toHaveLength(0)
    })

    it.each([...STRANGERS, "finance", "ordinary"])("%s changes nothing", async (who) => {
        const calls = [
            rpc(who, "repair_add", { p_product: "Radio", p_fault: "No sound" }),
            rpc(who, "repair_set_next", { p_id: item.id, p_holder_id: null, p_next_step: "Call", p_next_date: null }),
            close(who, item.id),
            rpc(who, "repair_reopen", { p_id: item.id }),
            rpc(who, "repair_add_photo", { p_id: item.id, p_path: `${item.id}/a.jpg`, p_file_name: "a.jpg", p_mime: "image/jpeg", p_size: 10 }),
        ]
        for (const { error } of await Promise.all(calls)) expect(error?.code).toBe("42501")
        expect(await ok(rpc(who, "repair_people"))).toHaveLength(0)
        expect(await ok(rpc(who, "repair_sor_search", { p_term: "policy" }))).toHaveLength(0)
    })

    it("lets nobody write the tables directly", async () => {
        const client = await clientFor("superAdmin")
        expect((await client.from("repairs").update({ state: "fixed", closing_note: "x" }).eq("id", item.id)).error).not.toBeNull()
        expect((await client.from("repairs").insert({ product: "x", fault: "y" })).error).not.toBeNull()
        expect((await client.from("repair_events").delete().eq("repair_id", item.id)).error).not.toBeNull()
        await expect(query("update public.repair_events set kind = 'x' where repair_id = $1", [item.id])).rejects.toThrow(/append-only/)
    })
})

describe("working an item", () => {
    it.each(WRITERS)("%s adds by hand, hands it on and closes it", async (who) => {
        const id = await ok(addByHand(who, { p_quantity: 2 }), "add")
        await ok(rpc(who, "repair_set_next", { p_id: id, p_holder_id: ids.technical, p_next_step: "Open it up", p_next_date: "2027-03-01" }), "next")
        await ok(close(who, id, "written_off", "Beyond repair"), "close")
        expect(await kindsOf(id)).toEqual(["added", "next_set", "closed"])
        const events = await eventsOf(id)
        expect(events.every((e) => e.actor_id === ids[who])).toBe(true)
        expect(events[1].detail).toMatchObject({ holder_to: "TCA Technical", next_step_to: "Open it up", next_date_to: "2027-03-01" })
    })

    it("closes only as one of the four outcomes, with a line on what was done", async () => {
        const id = await ok(addByHand("warehouse"))
        expect((await close("warehouse", id, "fixed", "  ")).error.message).toContain("one line on what was done")
        expect((await close("warehouse", id, "open", "Done")).error).not.toBeNull()
        for (const state of ["fixed", "replaced", "returned", "written_off"]) {
            await ok(close("warehouse", id, state), state)
            expect((await close("warehouse", id, state)).error.message).toContain("already closed")
            await ok(rpc("warehouse", "repair_reopen", { p_id: id }), "reopen")
        }
    })

    it("tells a new person once, and nobody about their own", async () => {
        const id = await ok(addByHand("outsider", { p_holder_id: ids.outsider }))
        const notices = () => query("select * from public.notifications where reference_id = $1", [id])
        expect(await notices()).toHaveLength(0)
        const next = (step) => ok(rpc("outsider", "repair_set_next", { p_id: id, p_holder_id: ids.warehouse, p_next_step: step, p_next_date: null }))
        await next("Test it")
        await next("Test it twice")
        expect(await notices()).toMatchObject([{ recipient_id: ids.warehouse, sender_id: ids.outsider, type: "REPAIR_HANDED_OVER" }])
    })

    it("names only someone who can open the list", async () => {
        expect((await addByHand("outsider", { p_holder_id: ids.dealOwner })).error.message).toContain("can't open the Repair list")
        const people = (await ok(rpc("warehouse", "repair_people"))).map((p) => p.id)
        expect(people).toContain(ids.finance)
        expect(people).not.toContain(ids.dealOwner)
    })
})

describe("the item on the SOR", () => {
    it("shows open items to someone with full access to the SOR, and nothing to others", async () => {
        const mine = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
        const product = `Saw ${randomUUID().slice(0, 8)}`
        const { item } = await naSlip({ opportunity_id: mine, description: product })
        const stock = await ok(addByHand("warehouse", { p_product: `${product} spare` }))
        const forSor = async (who, products) => ok(rpc(who, "repairs_for_sor", { p_opportunity_id: mine, p_products: products }))

        expect(await forSor("dealOwner")).toMatchObject([{ id: item.id, product, state: "open", fault: "Warehouse: Cracked housing" }])
        expect((await forSor("dealOwner", [`  ${product.toUpperCase()}  SPARE `])).map((r) => r.id).sort()).toEqual([item.id, stock].sort())
        expect(await forSor("hr")).toHaveLength(0)
        // Sales still can't read the table itself.
        expect(await ok((await clientFor("dealOwner")).from("repairs").select("id"))).toHaveLength(0)

        await ok(close("warehouse", item.id))
        expect(await forSor("dealOwner")).toHaveLength(0)
    })
})

describe("photos", () => {
    const upload = async (who, path) => (await clientFor(who)).storage.from("repair-photos").upload(path, new Blob(["x"], { type: "image/jpeg" }), { contentType: "image/jpeg" })
    const record = (who, id, path) => rpc(who, "repair_add_photo", { p_id: id, p_path: path, p_file_name: "a.jpg", p_mime: "image/jpeg", p_size: 1 })

    it("lets writers add and readers open them, and refuses the rest", async () => {
        const id = await ok(addByHand("warehouse"))
        const path = `${id}/${randomUUID()}-a.jpg`
        expect((await upload("finance", path)).error).not.toBeNull()
        expect((await upload("dealOwner", path)).error).not.toBeNull()
        expect((await record("warehouse", id, path)).error.message).toContain("isn't stored")
        expect((await upload("warehouse", path)).error).toBeNull()
        const photo = await ok(record("warehouse", id, path), "record")

        const open = async (who) => (await clientFor(who)).storage.from("repair-photos").createSignedUrl(path, 60)
        expect((await open("finance")).error).toBeNull()
        expect((await open("dealOwner")).error).not.toBeNull()

        expect((await rpc("technical", "repair_remove_photo", { p_photo_id: photo })).error.code).toBe("42501")
        await (await clientFor("technical")).storage.from("repair-photos").remove([path])
        expect((await open("warehouse")).error).toBeNull()

        await (await clientFor("warehouse")).storage.from("repair-photos").remove([path])
        await ok(rpc("warehouse", "repair_remove_photo", { p_photo_id: photo }), "remove")
        expect(await kindsOf(id)).toEqual(["added", "photo_added", "photo_removed"])
    })

    it("takes no photo on a closed item", async () => {
        const id = await ok(addByHand("warehouse"))
        await ok(close("warehouse", id))
        expect((await upload("warehouse", `${id}/b.jpg`)).error).not.toBeNull()
    })
})
