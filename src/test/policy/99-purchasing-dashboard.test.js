/**
 * Purchasing Dashboard (#322): purchasing_dashboard_rows. Every outstanding piece of buying, one row
 * per thing that owns the work, tagged with the group it is in. The groups are derived here and never
 * stored; one SOR sits in as many groups as apply. Counts only: no money column is ever served.
 *
 * One SOR carries work in several groups at once (#690: item groups follow the stored line status):
 *   Not checked       one Requested Item at Not checked
 *   Still canvassing  one Component with no Acquire (the matrix has a Go decision)
 *   Purchased         one Requested Item Purchased, on a Component no supplier has quoted (grp purchased)
 *
 * A Canvass belongs to a Purchase Request since #967, so it is no row of its own: a line counts as
 * canvassed once a supplier has quoted it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"
import { purgeIpas, raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()

let sorId, matrixId, lineId, requestId
let unpricedComp, orderedComp, orderedItemId
const sorIds = []
const RUN = Date.now() % 100000
const ipasIds = []
let directRequestId

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

const dashboard = async (who) => (await clientFor(who)).rpc("purchasing_dashboard_rows")
const mine = (rows) => (rows ?? []).filter((row) => row.opportunity_id === sorId)

async function makeComponent(position, name, acquire) {
    const comp = await asSvc(
        svc().from("costing_components").insert({ tender_line_id: lineId, position, name, quantity: 1, purchasing_incharge_id: ids.outsider }).select("id").single(),
        "Component",
    )
    if (acquire != null) {
        await asSvc(svc().from("costing_component_costs").upsert({ component_id: comp.id, acquire_unit: acquire }), "Acquire")
    }
    return comp.id
}

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")

    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sorIds.push(sorId)
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    matrixId = opened.data
    lineId = (
        await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Ambulance" }).select("id").single(), "Tender Line")
    ).id

    unpricedComp = await makeComponent(1, "Stretcher", null)
    await makeComponent(2, "Beacon", 1000)
    orderedComp = await makeComponent(3, "Siren", 2000)
    await asSvc(
        svc().from("costing_bid_decisions").insert({ matrix_id: matrixId, verdict: "go", reason: "fixture", final_offer_total: 0 }),
        "Bid Decision",
    )

    requestId = (
        await asSvc(svc().from("purchase_requests").insert({ opportunity_id: sorId, created_by: ids.dealOwner, buyer_id: ids.outsider }).select("id").single(), "request")
    ).id
    await asSvc(
        svc().from("purchase_request_items").insert({ request_id: requestId, name: "Spine board", source: "new", requested_by: ids.dealOwner }).select("id").single(),
        "Requested Item",
    )
    orderedItemId = (
        await asSvc(
            svc()
                .from("purchase_request_items")
                .insert({ request_id: requestId, name: "Siren", source: "new", requested_by: ids.dealOwner, component_id: orderedComp, status: "purchased", po_number: `P99${RUN}` })
                .select("id")
                .single(),
            "Ordered Item",
        )
    ).id
})

afterAll(async () => {
    await purgeIpas(ipasIds)
    if (directRequestId) {
        await svc().from("purchase_request_items").delete().eq("request_id", directRequestId)
        await svc().from("purchase_requests").delete().eq("id", directRequestId)
    }
    await svc().from("request_canvasses").delete().eq("request_id", requestId)
    await svc().from("purchase_request_items").delete().eq("request_id", requestId)
    await svc().from("purchase_requests").delete().eq("id", requestId)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
})

describe("who reads the dashboard", () => {
    it("serves a plain employee nothing", async () => {
        const { data, error } = await dashboard("ordinary")
        expect(error).toBeNull()
        expect(mine(data)).toEqual([])
    })

    it.each(["outsider", "finance", "superAdmin"])("serves %s every group", async (who) => {
        const { data, error } = await dashboard(who)
        expect(error).toBeNull()
        expect(mine(data).length).toBeGreaterThan(0)
    })
})

describe("one SOR in many groups", () => {
    it("puts the SOR in every group that applies, and in no other than the four status groups", async () => {
        const { data } = await dashboard("outsider")
        const groups = [...new Set(mine(data).map((row) => row.grp))].sort()
        expect(groups).toEqual(["not_checked", "purchased", "still_canvassing"])
    })

    it("names the record that owns each piece of work", async () => {
        const rows = mine((await dashboard("outsider")).data)
        const keyed = rows.map((row) => `${row.grp}:${row.target_kind}:${row.target_id}`).sort()
        expect(keyed).toEqual(
            [
                `purchased:purchase_request:${requestId}`,
                `still_canvassing:costing_matrix:${sorId}`,
                `not_checked:purchase_request:${requestId}`,
            ].sort(),
        )
    })

    it("counts the items each row holds", async () => {
        const rows = mine((await dashboard("outsider")).data)
        const count = (grp) => rows.filter((row) => row.grp === grp).reduce((sum, row) => sum + row.item_count, 0)
        expect(count("not_checked")).toBe(1)
        expect(count("still_canvassing")).toBe(1)
        expect(count("to_purchase")).toBe(0)
        expect(count("purchased")).toBe(1)
    })

    it("marks the item ordered with no canvass", async () => {
        const rows = mine((await dashboard("outsider")).data)
        expect(rows.find((row) => row.grp === "purchased").no_canvass_count).toBe(1)
    })

    it("carries the Buyer and the Canvasser for the filters", async () => {
        const rows = mine((await dashboard("outsider")).data)
        expect(rows.find((row) => row.target_kind === "purchase_request" && row.grp === "not_checked").buyer_id).toBe(ids.outsider)
        expect(rows.find((row) => row.target_kind === "purchase_request" && row.grp === "not_checked").canvasser_id).toBe(ids.outsider)
    })

    it("sends no money", async () => {
        const { data } = await dashboard("superAdmin")
        expect(Object.keys(mine(data)[0]).sort()).toEqual(
            ["buyer_id", "canvasser_id", "delivery_note", "grp", "item_count", "no_canvass_count", "opportunity_id", "project_title", "sales_reference", "request_id", "since", "target_id", "target_kind", "target_label"].sort(),
        )
    })
})

describe("what moves the SOR between groups", () => {
    it("stops counting a line as uncanvassed once a supplier has quoted it", async () => {
        const canvass = await asSvc(svc().from("request_canvasses").insert({ request_id: requestId, number: "x", created_by: ids.outsider }).select("id").single(), "Canvass")
        const supplier = await asSvc(svc().from("request_canvass_suppliers").insert({ canvass_id: canvass.id, supplier_name: `${MARKER} Quote` }).select("id").single(), "supplier")
        await asSvc(svc().from("request_canvass_quotes").insert({ canvass_id: canvass.id, supplier_id: supplier.id, item_id: orderedItemId }), "quote")
        try {
            const rows = mine((await dashboard("outsider")).data)
            expect(rows.find((row) => row.grp === "purchased").no_canvass_count).toBe(0)
            expect(rows.some((row) => row.target_kind === "canvass")).toBe(false)
        } finally {
            await svc().from("request_canvasses").delete().eq("id", canvass.id)
        }
    })

    it("puts the whole matrix back in Still canvassing when its decision is cleared", async () => {
        await asSvc(svc().from("costing_bid_decisions").update({ cleared_at: new Date().toISOString(), cleared_reason: "fixture" }).eq("matrix_id", matrixId), "clear")
        const rows = mine((await dashboard("outsider")).data)
        expect(rows.some((row) => row.grp === "to_purchase")).toBe(false)
        // #891: the Bid Decision is a move, not an item. Only the unpriced Stretcher counts.
        expect(rows.find((row) => row.target_kind === "costing_matrix").item_count).toBe(1)
        await asSvc(svc().from("costing_bid_decisions").update({ cleared_at: null, cleared_reason: null }).eq("matrix_id", matrixId), "unclear")
    })

    it("keeps the matrix row with a count of 0 when only the Bid Decision is pending (#891)", async () => {
        await asSvc(svc().from("costing_bid_decisions").update({ cleared_at: new Date().toISOString(), cleared_reason: "fixture" }).eq("matrix_id", matrixId), "clear")
        await asSvc(svc().from("costing_component_costs").upsert({ component_id: unpricedComp, acquire_unit: 500 }), "Acquire")
        try {
            const rows = mine((await dashboard("outsider")).data)
            const matrix = rows.find((row) => row.target_kind === "costing_matrix")
            expect(matrix).toMatchObject({ grp: "still_canvassing", item_count: 0 })
        } finally {
            await asSvc(svc().from("costing_component_costs").update({ acquire_unit: null }).eq("component_id", unpricedComp), "Unprice")
            await asSvc(svc().from("costing_bid_decisions").update({ cleared_at: null, cleared_reason: null }).eq("matrix_id", matrixId), "unclear")
        }
    })
})

async function raiseIpas(po) {
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "project",
        p_sor_ids: [sorId],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 990000 + RUN, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 553, name: "Scorpe Technologies", contact: null },
            lines: [{ line_id: 940000 + RUN, product_id: 5350, name: "Siren", quantity: 1, unit: "Unit", price_unit: 1, price_subtotal: 1, taxes: [], analytic: [] }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    ipasIds.push(data.id)
    return data.id
}

describe("the known gaps (#322 follow-up)", () => {
    it("lists an order whose PO has an IPAS under that IPAS, so it opens there", async () => {
        const ipasId = await raiseIpas(`P99${RUN}`)
        const rows = mine((await dashboard("outsider")).data)
        const onOrder = rows.find((row) => row.grp === "purchased")
        expect(onOrder).toMatchObject({ target_kind: "ipas", target_id: ipasId, request_id: requestId, item_count: 1 })
    })

    it("leaves an item received on an IPAS out of every group (a Transmittal check is not a group)", async () => {
        await asSvc(svc().from("purchase_request_items").update({ status: "received" }).eq("request_id", requestId).eq("status", "purchased"), "receive")
        const rows = mine((await dashboard("outsider")).data)
        expect(rows.some((row) => row.target_kind === "ipas")).toBe(false)
        expect(rows.some((row) => row.grp === "purchased")).toBe(false)
        await asSvc(svc().from("purchase_request_items").update({ status: "purchased" }).eq("request_id", requestId).eq("status", "received"), "unreceive")
    })

    it("counts a Direct request, which has no SOR", async () => {
        directRequestId = (await asSvc(svc().from("purchase_requests").insert({ created_by: ids.dealOwner, title: `${MARKER} Direct` }).select("id").single(), "direct")).id
        await asSvc(svc().from("purchase_request_items").insert({ request_id: directRequestId, name: "Toner", source: "new", requested_by: ids.dealOwner }), "direct item")
        const { data } = await dashboard("outsider")
        const direct = data.find((row) => row.target_id === directRequestId)
        // Named by its own title, so many Direct requests can be told apart and searched.
        expect(direct).toMatchObject({ opportunity_id: null, project_title: `${MARKER} Direct`, grp: "not_checked", item_count: 1 })
        expect(mine((await dashboard("ordinary")).data)).toEqual([])
        expect((await dashboard("ordinary")).data.some((row) => row.target_id === directRequestId)).toBe(false)
    })
})
