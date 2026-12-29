/**
 * The delivery checklist (#2012, spec #2009), "Check before leaving".
 *
 *   - A check lists the SOR's products and the Inclusions of its bundles. No price.
 *   - An item in repair comes with the check, to warn on its line.
 *   - A part delivery sends what is going today; the next check lists the rest.
 *   - A resend from the phone changes nothing, and the latest change per line wins.
 *   - "Something is missing" tells the Deal Owner and Purchasing what.
 *   - Nothing else reads a check: it never blocks.
 *   - Logistics, Purchasing, Super Admins, the Warehouse and Technical lists, the SOR's deal team and its
 *     open Stage participants write; they and anyone with full access read. Everyone else is refused.
 *   - Every change leaves a history line, and the history can't be changed.
 *
 * `outsider` holds Purchasing, `logistics` Logistics; `warehouse` and `technical` are on their lists.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { dropLiveSaleType, liveSaleTypeFields, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const ok = async (promise, label = "call") => {
    const { data, error } = await promise
    if (error) throw new Error(`${label}: ${error.message}`)
    return data
}
const query = async (text, values) => (await sql().query(text, values)).rows

const MIGRATION = readFileSync("supabase/migrations/20270205220000_2012_delivery_checklist.sql", "utf8")
const WRITERS = ["outsider", "logistics", "superAdmin", "warehouse", "technical", "dealOwner", "support", "stageParticipant"]
const STRANGERS = ["ordinary", "finance", "hr", "ipasSigner"]
const NOTICE = "DELIVERY_CHECK_MISSING"

const sors = []
let sor
let logisticsGroup

/** An SOR with two products, the first a bundle with one Inclusion (and one not required). */
async function makeDelivery() {
    const { sale_type_id, flow_stage_id } = await liveSaleTypeFields()
    const id = await makeSor({
        registeredBy: ids.dealOwner,
        dealOwnerId: ids.dealOwner,
        supportSales1Id: ids.support,
        saleTypeId: sale_type_id,
        flowStageId: flow_stage_id,
    })
    sors.push(id)
    const items = await query(
        `insert into public.sales_opportunity_items (opportunity_id, product_name, unit, quantity, unit_price, sort_order)
         values ($1, 'Rescue Truck', 'Unit', 3, 987654, 1), ($1, 'Winch', 'pcs', 5, 123456, 2) returning id, product_name`,
        [id],
    )
    const truck = items.find((i) => i.product_name === "Rescue Truck")
    const [matrix] = await query("insert into public.costing_matrices (opportunity_id) values ($1) returning id", [id])
    const [line] = await query(
        `insert into public.costing_tender_lines (matrix_id, position, tender_specification, quantity, source, sor_item_id)
         values ($1, 1, 'Truck', 3, 'sor_line', $2) returning id`,
        [matrix.id, truck.id],
    )
    const [bundle] = await query(
        "insert into public.costing_components (tender_line_id, position, name, is_bundle, quantity) values ($1, 1, 'Truck body', true, 3) returning id",
        [line.id],
    )
    await query(
        `insert into public.costing_inclusions (component_id, position, description, quantity, unit, completeness)
         values ($1, 1, 'Beacon light', 2, 'pcs', 'COVERED'), ($1, 2, 'Spare wheel', 1, 'pcs', 'NOT_REQUIRED')`,
        [bundle.id],
    )
    return id
}

const get = async (who, id = sor) => ok(rpc(who, "delivery_check_get", { p_opportunity_id: id }), "get")
const start = async (who = "warehouse", id = sor) => ok(rpc(who, "delivery_check_start", { p_opportunity_id: id }), "start")
const openCheck = async (id = sor, who = "warehouse") => (await get(who, id)).checks.find((c) => c.state === "open")
const lineOf = (check, name) => check.lines.find((l) => l.description === name)
const put = (who, check, line, over = {}) =>
    rpc(who, "delivery_check_put_line", {
        p_check_id: check,
        p_line_id: line.id,
        p_at: new Date().toISOString(),
        p_ticked: false,
        p_counted: null,
        p_going: line.going,
        p_note: null,
        ...over,
    })
const save = (who, check, outcome = "all_set", over = {}) =>
    rpc(who, "delivery_check_save", { p_check_id: check, p_outcome: outcome, ...over })
const eventsOf = async (check) => query("select * from public.delivery_check_events where check_id = $1 order by created_at", [check])
const logsOf = async (id) => query("select * from public.sales_opportunity_logs where opportunity_id = $1 and content like 'Delivery check %'", [id])
const noticesOf = async (id) => query("select recipient_id, message from public.notifications where type = $1 and reference_id = $2", [NOTICE, id])

beforeAll(async () => {
    await ensureCastLoaded()
    await ok(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchaser")
    ;[{ id: logisticsGroup }] = await query("select id from public.access_groups where key = 'logistics'")
    await ok(rpc("superAdmin", "access_add_member", { p_employee: ids.logistics, p_group: logisticsGroup }), "logistics")
    for (const [list_key, who] of [["transmittal_warehouse", "warehouse"], ["transmittal_technical", "technical"]]) {
        await ok(svc().from("ipas_signer_lists").upsert({ list_key, employee_id: ids[who] }, { onConflict: "list_key,employee_id" }))
    }
    sor = await makeDelivery()
    // The Stage Participant: an open window on the SOR's current Stage.
    const [visit] = await query(
        `insert into public.sor_stage_visits (opportunity_id, flow_stage_id, sequence)
         select id, flow_stage_id, coalesce((select max(sequence) from public.sor_stage_visits where opportunity_id = $1), 0) + 1
           from public.sales_opportunities where id = $1 returning id`,
        [sor],
    )
    await query(
        `insert into public.sor_stage_participants (opportunity_id, employee_id, source, opened_visit_id, until_rule)
         values ($1, $2, 'assignment', $3, 'stage_left')`,
        [sor, ids.stageParticipant, visit.id],
    )
})

afterAll(async () => {
    await query("delete from public.notifications where type = $1", [NOTICE])
    await svc().from("ipas_signer_lists").delete().in("list_key", ["transmittal_warehouse", "transmittal_technical"]).in("employee_id", [ids.warehouse, ids.technical])
    // Repair history can't be deleted, so the fixtures' items go with the triggers off.
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const mine = "select id from public.repairs where fault like '2012 %'"
        await client.query(`delete from public.repair_events where repair_id in (${mine})`)
        await client.query("delete from public.repairs where fault like '2012 %'")
        await client.query("commit")
    } finally {
        client.release()
    }
    await query("delete from public.delivery_checks where opportunity_id = any($1::uuid[])", [sors])
    await purgeCostingForSors(sors)
    await query("delete from public.sales_opportunities where id = any($1::uuid[])", [sors])
    await dropLiveSaleType()
    await rpc("superAdmin", "access_remove_member", { p_employee: ids.logistics, p_group: logisticsGroup })
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("what a check lists", () => {
    it("lists the SOR's products and the Inclusions of its bundle, and sends no price", async () => {
        const id = await makeDelivery()
        await start("warehouse", id)
        const data = await get("warehouse", id)
        const [check] = data.checks
        expect(check.lines.map((l) => [l.kind, l.description, Number(l.going)])).toEqual([
            ["product", "Rescue Truck", 3],
            ["inclusion", "Beacon light", 6],
            ["product", "Winch", 5],
        ])
        expect(lineOf(check, "Beacon light")).toMatchObject({ parent_line_id: lineOf(check, "Rescue Truck").id, parent_label: "Rescue Truck" })
        expect(JSON.stringify(data)).not.toMatch(/987654|123456|unit_price/)
    })

    it("keeps one open check per SOR and numbers it", async () => {
        const id = await makeDelivery()
        const first = await start("warehouse", id)
        expect(await start("technical", id)).toBe(first)
        const data = await get("warehouse", id)
        expect(data.checks.map((c) => [c.trip, c.state])).toEqual([[1, "open"]])
    })

    it("brings the open repairs of the SOR and of stock items with the same name", async () => {
        const id = await makeDelivery()
        await start("warehouse", id)
        await ok(rpc("warehouse", "repair_add", { p_product: "Winch", p_fault: "2012 cable cut", p_opportunity_id: id }))
        await ok(rpc("warehouse", "repair_add", { p_product: "  beacon   LIGHT", p_fault: "2012 cracked" }))
        await ok(rpc("warehouse", "repair_add", { p_product: "2012 Radio", p_fault: "2012 no sound" }))
        const faults = (await get("warehouse", id)).repairs.map((r) => r.fault).sort()
        expect(faults).toEqual(["2012 cable cut", "2012 cracked"])
    })

    it("is ready to deliver once goods are bought, not before", async () => {
        const id = await makeDelivery()
        expect((await get("dealOwner", id)).ready).toBe(false)
        const [stage] = await query("select flow_stage_id from public.sales_opportunities where id = $1", [id])
        const [condition] = await query(
            "insert into public.stage_conditions (stage_id, kind, label) values ($1, 'goods_checked', '2012 goods') returning id",
            [stage.flow_stage_id],
        )
        try {
            await query(
                `insert into public.sor_stage_visits (opportunity_id, flow_stage_id, sequence, left_at)
                 values ($1, $2, 900, now())`,
                [id, stage.flow_stage_id],
            )
            expect((await get("dealOwner", id)).ready).toBe(true)
        } finally {
            await query("delete from public.stage_conditions where id = $1", [condition.id])
        }
    })
})

describe("a part delivery", () => {
    it("lists the rest on the next check", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const [open] = (await get("warehouse", id)).checks
        await ok(put("warehouse", check, lineOf(open, "Rescue Truck"), { p_going: 1, p_ticked: true }))
        await ok(put("warehouse", check, lineOf(open, "Beacon light"), { p_going: 0 }))
        await ok(save("warehouse", check))
        const next = await start("warehouse", id)
        expect(next).not.toBe(check)
        const rest = await openCheck(id)
        expect(rest.trip).toBe(2)
        expect(rest.lines.map((l) => [l.description, Number(l.going), Number(l.sent_before)])).toEqual([
            ["Rescue Truck", 2, 1],
            ["Beacon light", 6, 0],
        ])
    })

    it("lists again what was missing or not ticked", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const [open] = (await get("warehouse", id)).checks
        const winch = lineOf(open, "Winch")
        await ok(put("warehouse", check, winch, { p_ticked: true, p_counted: 4 }))
        await ok(save("warehouse", check, "missing", { p_missing_line_ids: [winch.id] }))
        await start("warehouse", id)
        expect(Number(lineOf(await openCheck(id), "Winch").going)).toBe(1)
        expect(Number(lineOf(await openCheck(id), "Rescue Truck").going)).toBe(3)
    })

    it("refuses more than is still to send, and a minus", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const winch = lineOf(await openCheck(id), "Winch")
        expect((await put("warehouse", check, winch, { p_going: 6 })).error.message).toMatch(/no more than 5/)
        expect((await put("warehouse", check, winch, { p_going: -1 })).error.code).toBe("22023")
        expect((await put("warehouse", check, winch, { p_counted: -1 })).error.code).toBe("22023")
    })
})

describe("sent from a phone that lost signal", () => {
    it("takes the latest change per line and ignores an older or repeated one, with one history line each", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const winch = lineOf(await openCheck(id), "Winch")
        const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString()

        const sent = { p_at: at(5), p_ticked: true, p_counted: 5 }
        expect(await ok(put("warehouse", check, winch, sent))).toBe("saved")
        expect(await ok(put("warehouse", check, winch, sent))).toBe("stale")
        expect(await ok(put("technical", check, winch, { p_at: at(9), p_note: "older" }))).toBe("stale")
        expect(lineOf(await openCheck(id), "Winch")).toMatchObject({ ticked: true, note: null })
        expect((await eventsOf(check)).map((e) => e.kind)).toEqual(["started", "line_changed"])
    })

    it("adds a typed line once, and saves once", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const line = { id: randomUUID(), going: 2 }
        const at = new Date(Date.now() - 60_000).toISOString()
        const extra = { p_at: at, p_description: "Extension cord", p_unit: "pcs" }
        await ok(put("warehouse", check, line, extra))
        expect(await ok(put("warehouse", check, line, extra))).toBe("stale")
        await ok(save("warehouse", check))
        await ok(save("warehouse", check), "resend")
        // A tick resent after the save is quiet; a new one is refused.
        expect(await ok(put("warehouse", check, line, extra))).toBe("stale")
        expect((await put("warehouse", check, line, { p_ticked: true })).error.message).toMatch(/already saved/)
        expect((await save("technical", check)).error.message).toMatch(/already saved/)
        expect(await logsOf(id)).toHaveLength(1)
        expect((await eventsOf(check)).filter((e) => e.kind === "all_set")).toHaveLength(1)
        expect(await query("select 1 from public.delivery_check_lines where check_id = $1 and kind = 'extra'", [check])).toHaveLength(1)
    })
})

describe("saving", () => {
    it("All set keeps who and when, and writes a line in the SOR's own log", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        await ok(save("technical", check))
        const [saved] = (await get("dealOwner", id)).checks
        expect(saved.state).toBe("all_set")
        expect(saved.saved_by_name).toBeTruthy()
        expect(saved.saved_at).toBeTruthy()
        const [log] = await logsOf(id)
        expect(log).toMatchObject({ author_id: ids.technical, type: "SYSTEM", content: "Delivery check 1: all set." })
        expect(await noticesOf(id)).toEqual([])
    })

    it("Something is missing tells the Deal Owner and Purchasing exactly what", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const winch = lineOf(await openCheck(id), "Winch")
        await ok(put("warehouse", check, winch, { p_counted: 4 }))
        expect((await save("warehouse", check, "missing")).error.message).toMatch(/say what is missing/)
        expect((await save("warehouse", check, "missing", { p_missing_line_ids: [randomUUID()] })).error.code).toBe("22023")
        await ok(save("warehouse", check, "missing", { p_missing_line_ids: [winch.id], p_note: "Still with the supplier" }))
        const notices = await noticesOf(id)
        const told = notices.map((n) => n.recipient_id)
        expect(told).toContain(ids.dealOwner)
        expect(told).toContain(ids.outsider)
        expect(told).not.toContain(ids.warehouse)
        expect(told).not.toContain(ids.finance)
        expect(notices[0].message).toContain("Missing: Winch (4 of 5 here). Note: Still with the supplier")
        expect((await logsOf(id))[0].content).toContain("something is missing. Missing: Winch (4 of 5 here)")
    })

    it("never blocks: nothing in the database acts on a check", async () => {
        const readers = await query(
            `select proname, provolatile from pg_proc where pronamespace = 'public'::regnamespace
              and prosrc ~ 'delivery_check' and proname !~ '^_?delivery_' order by proname collate "C"`,
        )
        // How long past deliveries took (#1990), and when a similar contract was delivered and what was missing
        // (#1991). Stable functions, so Postgres itself lets none of them write.
        expect(readers).toEqual([
            { proname: "_similar_done_on", provolatile: "s" },
            { proname: "_similar_item", provolatile: "s" },
            { proname: "_still_time_samples", provolatile: "s" },
        ])
    })
})

describe("who may", () => {
    it("lets the people who work the delivery start, tick and save", async () => {
        for (const who of WRITERS) {
            expect((await get(who))?.can_write, who).toBe(true)
        }
        const check = await start("stageParticipant")
        const winch = lineOf(await openCheck(), "Winch")
        for (const who of WRITERS) {
            await ok(put(who, check, winch, { p_note: who }), who)
        }
    })

    it("refuses everyone else, reading and writing, and direct table writes", async () => {
        const check = await start()
        const winch = lineOf(await openCheck(), "Winch")
        for (const who of STRANGERS) {
            expect(await get(who), who).toBeNull()
            expect((await rpc(who, "delivery_check_start", { p_opportunity_id: sor })).error?.code, who).toBe("42501")
            expect((await put(who, check, winch, { p_ticked: true })).error?.code, who).toBe("42501")
            expect((await save(who, check)).error?.code, who).toBe("42501")
            const client = await clientFor(who)
            for (const table of ["delivery_checks", "delivery_check_lines", "delivery_check_events"]) {
                expect((await client.from(table).select("id")).data, `${who} ${table}`).toEqual([])
            }
        }
        const writer = await clientFor("warehouse")
        expect((await writer.from("delivery_check_lines").update({ ticked: true }).eq("id", winch.id)).error.code).toBe("42501")
        expect((await writer.from("delivery_checks").insert({ opportunity_id: sor, trip: 99 })).error.code).toBe("42501")
    })

    it("refuses the internal helpers", async () => {
        const { error } = await rpc("warehouse", "_delivery_event", { p_check: randomUUID(), p_actor: ids.warehouse, p_kind: "x" })
        expect(error).not.toBeNull()
    })

    it("stops a Stage Participant once the window closes", async () => {
        await query("update public.sor_stage_participants set closed_at = now() where opportunity_id = $1", [sor])
        expect(await get("stageParticipant")).toBeNull()
        await query("update public.sor_stage_participants set closed_at = null where opportunity_id = $1", [sor])
    })
})

describe("photos", () => {
    const file = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" })
    const bucket = async (who) => (await clientFor(who)).storage.from("delivery-photos")

    it("stores and records one once, and keeps strangers out", async () => {
        const id = await makeDelivery()
        const check = await start("warehouse", id)
        const winch = lineOf(await openCheck(id), "Winch")
        const photo = randomUUID()
        const path = `${check}/${winch.id}/${photo}-a.png`
        expect((await (await bucket("ordinary")).upload(path, file(), { contentType: "image/png" })).error).not.toBeNull()
        await ok((await bucket("warehouse")).upload(path, file(), { contentType: "image/png" }), "upload")
        const args = { p_photo_id: photo, p_line_id: winch.id, p_path: path, p_file_name: "a.png", p_mime: "image/png", p_size: 4 }
        expect((await rpc("ordinary", "delivery_check_add_photo", args)).error.code).toBe("42501")
        await ok(rpc("warehouse", "delivery_check_add_photo", args))
        await ok(rpc("warehouse", "delivery_check_add_photo", args), "resend")
        expect(lineOf(await openCheck(id), "Winch").photos).toHaveLength(1)
        expect((await eventsOf(check)).filter((e) => e.kind === "photo_added")).toHaveLength(1)
        expect((await (await bucket("dealOwner")).createSignedUrl(path, 60)).error).toBeNull()
        expect((await (await bucket("ordinary")).createSignedUrl(path, 60)).error).not.toBeNull()
        expect((await rpc("warehouse", "delivery_check_add_photo", { ...args, p_photo_id: randomUUID(), p_path: `${check}/x/none.png` })).error.code).toBe(
            "22023",
        )
    })
})

describe("history and reruns", () => {
    it("can't be changed, even by the service role", async () => {
        const check = await start()
        const { error } = await svc().from("delivery_check_events").delete().eq("check_id", check)
        expect(error.message).toMatch(/append-only/)
    })

    it("is safe to run twice", async () => {
        await query(MIGRATION)
        await query(MIGRATION)
    })
})
