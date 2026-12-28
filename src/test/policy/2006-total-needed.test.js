/**
 * Total needed (#2006, spec #2002): total_needed_rows, every Requested Item still to buy. The adding
 * up is the client's (src/utils/totalNeeded.js); it is applied here to the real rows.
 *
 * `outsider` holds Purchasing access, `finance` Finance access, `superAdmin` reads all.
 * `ordinary`, `technical` and `dealOwner` (on the SOR) have no Purchasing Dashboard.
 * Rows are written with the service role: how an item gets its status is tested elsewhere.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { groupNeeded } from "../../utils/totalNeeded.js"

const svc = () => serviceClient()
const DAY = 86_400_000
const PRODUCT = 2006001
const manilaDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(ms))

const flagged = []
const sorIds = []
const requestIds = []
let saleTypeId, flowId, stageId, snapshotId
let datedSor, deadlineSor, goneSor
let dated, late, plain, direct, gone, deleted, declined

const insert = async (table, row) => {
    const { data, error } = await svc().from(table).insert(row).select("id").single()
    if (error) throw new Error(`Seeding ${table}: ${error.message}`)
    return data.id
}
const update = async (table, id, patch) => {
    const { error } = await svc().from(table).update(patch).eq("id", id)
    if (error) throw new Error(`Updating ${table}: ${error.message}`)
}

async function makeRequest(fields) {
    const id = await insert("purchase_requests", { created_by: ids.dealOwner, ...fields })
    requestIds.push(id)
    return id
}
async function makeProject() {
    const sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sorIds.push(sorId)
    return { sorId, requestId: await makeRequest({ opportunity_id: sorId }) }
}

const item = (requestId, fields = {}) =>
    insert("purchase_request_items", {
        request_id: requestId,
        source: "new",
        odoo_product_id: PRODUCT,
        name: `${MARKER} Harness`,
        unit: "pc",
        quantity: 10,
        status: "to_purchase",
        requested_by: ids.dealOwner,
        ...fields,
    })

const read = async (who = "outsider") => (await clientFor(who)).rpc("total_needed_rows")
/** This file's rows only, keyed by item id: the local database may hold others. */
async function mine(who) {
    const { data, error } = await read(who)
    if (error) throw new Error(error.message)
    return new Map(data.filter((row) => requestIds.includes(row.request_id)).map((row) => [row.item_id, row]))
}

beforeAll(async () => {
    await ensureCastLoaded()
    for (const [who, flag] of [["outsider", "has_purchasing_flow"], ["finance", "has_finance_flow"]]) {
        const { data: had } = await svc().from("employees").select(flag).eq("id", ids[who]).single()
        if (had?.[flag]) continue
        await update("employees", ids[who], { [flag]: true })
        flagged.push([who, flag])
    }

    saleTypeId = await insert("sale_types", { name: `${MARKER} Total needed` })
    flowId = await insert("sales_flows", { sale_type_id: saleTypeId })
    stageId = await insert("flow_stages", { flow_id: flowId, name: `${MARKER} NTP 2006`, sort_order: 10 })
    snapshotId = await insert("flow_snapshots", {
        flow_id: flowId,
        version: 9306,
        snapshot_data: { conditions: [{ stage_id: stageId, kind: "deadline", label: "Delivery Deadline", config: { days: 15 } }] },
    })

    ;({ sorId: datedSor, requestId: dated } = await makeProject())
    ;({ sorId: deadlineSor, requestId: late } = await makeProject())
    ;({ requestId: plain } = await makeProject())
    ;({ sorId: goneSor, requestId: gone } = await makeProject())
    direct = await makeRequest({ title: `${MARKER} Stock room` })
    deleted = await makeRequest({ title: `${MARKER} Deleted` })
    declined = await makeRequest({ title: `${MARKER} Declined` })

    await update("sales_opportunities", datedSor, { date_of_delivery: "2027-03-01" })
    for (const sorId of [datedSor, deadlineSor]) {
        await update("sales_opportunities", sorId, { flow_snapshot_id: snapshotId })
        await svc().from("sor_stage_visits").delete().eq("opportunity_id", sorId)
        await insert("sor_stage_visits", {
            opportunity_id: sorId, flow_stage_id: stageId, flow_snapshot_id: snapshotId, sequence: 1,
            entered_at: "2027-01-10T20:00:00Z",
        })
    }
})

afterAll(async () => {
    await svc().from("purchase_requests").update({ deleted_at: null }).in("id", requestIds)
    await svc().from("purchase_requests").delete().in("id", requestIds)
    await svc().from("sor_stage_visits").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_snapshots").delete().eq("flow_id", flowId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
    for (const [who, flag] of flagged) await update("employees", ids[who], { [flag]: false })
})

describe("what is counted", () => {
    it("adds up To purchase and Still canvassing items of one product, and the total equals its lines", async () => {
        const wanted = [
            await item(dated, { quantity: 10.1 }),
            await item(late, { quantity: 0.2, status: "still_canvassing" }),
            await item(direct, { quantity: 4 }),
        ]
        const rows = await mine()
        expect(wanted.every((id) => rows.has(id))).toBe(true)
        const [group] = groupNeeded(wanted.map((id) => rows.get(id))).products
        expect(group.total).toBe(14.3)
        expect(group.lines).toHaveLength(3)
    })

    it("leaves out Requested, Available, Purchased, Received, Cannot source and Cancelled items", async () => {
        const skipped = []
        for (const status of ["not_checked", "available", "purchased", "received", "cannot_source", "cancelled"]) {
            skipped.push(await item(plain, { status }))
        }
        const rows = await mine()
        expect(skipped.filter((id) => rows.has(id))).toEqual([])
    })

    it("leaves out deleted and declined requests, and the requests of a deleted or test SOR", async () => {
        const skipped = [await item(deleted), await item(declined), await item(gone)]
        expect([...(await mine()).keys()].filter((id) => skipped.includes(id))).toHaveLength(3)
        await update("purchase_requests", deleted, { deleted_at: new Date().toISOString(), delete_reason: "fixture" })
        await update("purchase_requests", declined, { approval_state: "declined" })
        await update("sales_opportunities", goneSor, { is_deleted: true })
        expect([...(await mine()).keys()].filter((id) => skipped.includes(id))).toEqual([])
        await update("sales_opportunities", goneSor, { is_deleted: false, is_scratch: true })
        expect([...(await mine()).keys()].filter((id) => skipped.includes(id))).toEqual([])
    })

    it("counts only what is left of an item partly bought or received on its P0", async () => {
        const bought = await item(plain, { po_number: "P09001", po_state: "confirmed", po_ordered: 4, po_received: 1 })
        const received = await item(plain, { po_number: "P09002", po_state: "confirmed", po_ordered: 2, odoo_received_qty: 7 })
        const all = await item(plain, { po_number: "P09003", po_state: "confirmed", po_ordered: 10 })
        const rfq = await item(plain, { po_number: "P09004", po_state: "rfq", po_ordered: 6 })
        // Undoing Purchased clears the P0 number and leaves its figures behind.
        const undone = await item(plain, { po_state: "confirmed", po_ordered: 10 })
        const rows = await mine()
        expect([bought, received, rfq, undone].map((id) => rows.get(id)?.quantity)).toEqual([6, 3, 10, 10])
        expect(rows.has(all)).toBe(false)
    })

    it("gives an item with no Odoo product its own row, listed apart", async () => {
        const first = await item(direct, { odoo_product_id: null, name: "Custom bracket" })
        const second = await item(direct, { odoo_product_id: null, name: "Custom bracket" })
        const rows = await mine()
        const { products, byHand } = groupNeeded([rows.get(first), rows.get(second)])
        expect(products).toEqual([])
        expect(byHand.map((g) => g.total)).toEqual([10, 10])
    })

    it("names the project, and dates a line by its Date of Delivery, else its deadline, else none", async () => {
        const a = await item(dated)
        const b = await item(late)
        const c = await item(plain)
        const d = await item(direct)
        const e = await item(await makeRequest({ title: `${MARKER} Spares`, for_opportunity_id: datedSor }))
        const rows = await mine()
        const deadline = manilaDay(Date.parse("2027-01-10T20:00:00Z") + 15 * DAY)
        expect(rows.get(a)).toMatchObject({ needed_on: "2027-03-01", date_kind: "needed_by", project_title: `${MARKER} Rope Rescue Equipment` })
        expect(rows.get(a).sor_reference).toBeTruthy()
        expect(rows.get(b)).toMatchObject({ needed_on: deadline, date_kind: "deadline" })
        expect(rows.get(c)).toMatchObject({ needed_on: null, date_kind: null })
        expect(rows.get(d)).toMatchObject({ needed_on: null, sor_reference: null, request_title: `${MARKER} Stock room` })
        expect(rows.get(e)).toMatchObject({ needed_on: "2027-03-01", request_title: `${MARKER} Spares` })
        expect(rows.get(a).request_number).toMatch(/^PR_/)
    })
})

describe("who reads it", () => {
    let id
    beforeAll(async () => {
        id = await item(plain)
    })

    it.each(["outsider", "finance", "superAdmin"])("gives %s the rows, with no price on them", async (who) => {
        const row = (await mine(who)).get(id)
        expect(Object.keys(row).filter((key) => /price|amount|cost|currency/.test(key))).toEqual([])
    })

    it.each(["ordinary", "technical", "dealOwner"])("gives %s nothing", async (who) => {
        const { data, error } = await read(who)
        expect(error).toBeNull()
        expect(data).toEqual([])
    })

    it("refuses someone not signed in", async () => {
        const { error } = await anonymousClient().rpc("total_needed_rows")
        expect(error?.code).toBe("42501")
    })
})
