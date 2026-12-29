/**
 * "Is there still time?" on the Bid Decision (#1990, spec #1989): who reads it, which past orders are counted,
 * the usual and the slow case, fewer than five, typed days with their history, and what a decision saw.
 *
 * The cast: dealOwner is the Deal Team, ipasSigner is on the decider list, outsider holds Purchasing access
 * with no part in the deal (no Bid Decision, #1107), finance and ordinary have no tier.
 *
 * Past orders are written with triggers off (their own rules are tested elsewhere). Days are offsets from today.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors, clearSeededCostRows } from "./support/costing.js"
import { purgeIpas } from "./support/ipas.js"

const svc = () => serviceClient()
const SECRET_CLIENT = `${MARKER} Hidden Past Client`
const SECRET_SUPPLIER = `${MARKER} Hidden Past Supplier`

let saleTypeId, flowId, stageId, sorId, matrixId, componentId, lineId
const sorIds = []
const ipasIds = []
let poSeq = 0

const day = (offset) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * 86_400_000))

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

async function raw(work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const out = await work(client)
        await client.query("commit")
        return out
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

/**
 * A past order. `steps` maps an IPAS Status step to its day offset; `award` links a past SOR awarded that day.
 */
async function pastOrder({ source = "import", steps = {}, award = null, practice = false, state = "filed" }) {
    let opportunityId = null
    if (award !== null || practice) {
        opportunityId = await makeSor({ registeredBy: ids.dealOwner, saleTypeId, flowStageId: stageId, companyName: SECRET_CLIENT })
        sorIds.push(opportunityId)
        await raw((db) =>
            db.query("update public.sales_opportunities set date_of_award = $2, is_scratch = $3 where id = $1", [
                opportunityId,
                award === null ? null : day(award),
                practice,
            ]),
        )
    }
    const po = `P9${String(199000 + (poSeq += 1)).padStart(6, "0")}`
    const id = await raw(async (db) => {
        const { rows } = await db.query(
            `insert into public.ipas (po_number, priority, source, purpose, odoo_copy, state, status)
             values ($1, 'high', $2, 'inventory', $3, $4, 'delivered') returning id`,
            [po, source, JSON.stringify({ po: { name: po }, supplier: { name: SECRET_SUPPLIER } }), state],
        ).catch((error) => {
            throw new Error(`past order: ${error.message}`)
        })
        for (const [step, offset] of Object.entries(steps)) {
            await db.query("insert into public.ipas_status_steps (ipas_id, step, reached_on, set_by) values ($1, $2, $3, $4)", [
                rows[0].id,
                step,
                day(offset),
                ids.dealOwner,
            ])
        }
        if (opportunityId) await db.query("insert into public.ipas_sors (ipas_id, opportunity_id) values ($1, $2)", [rows[0].id, opportunityId])
        return rows[0].id
    })
    ipasIds.push(id)
    return id
}

/** An imported order ordered on day -300: ready after `production` days; arrival and clearing when given. */
const imported = ({ production, shipping = null, customs = null, award = null }) => {
    const steps = { ordered: -300, ready_for_shipment: -300 + production }
    if (shipping !== null) steps.customs = -300 + production + shipping
    if (customs !== null) steps.local_hub = -300 + production + shipping + customs
    return pastOrder({ steps, award: award === null ? null : -300 - award })
}

const read = async (who) => {
    const { data, error } = await (await clientFor(who)).rpc("costing_still_time", { p_opportunity_id: sorId })
    if (error) throw new Error(`costing_still_time as ${who}: ${error.message}`)
    return data
}
const stepOf = (estimate, name) => estimate.steps.find((s) => s.step === name)
const type = async (who, step, days, reason = "We asked the supplier") =>
    (await (await clientFor(who)).rpc("costing_type_bid_time_step", { p_matrix_id: matrixId, p_step: step, p_days: days, p_reason: reason })).error
const decide = async (verdict) =>
    (await clientFor("ipasSigner")).rpc("costing_decide_bid", { p_matrix_id: matrixId, p_verdict: verdict, p_reason: "Reason for the decision" })
const deadline = (offset) =>
    asSvc(svc().from("sales_opportunities").update({ date_of_delivery: offset === null ? null : day(offset) }).eq("id", sorId), "deadline")
const partSource = (source) => asSvc(svc().from("costing_components").update({ source }).eq("id", componentId), "part source")

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")

    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} Still time` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Still time Stage`, sort_order: 10 }).select("id").single(), "stage")).id

    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    sorIds.push(sorId)
    await asSvc(svc().from("costing_signer_lists").insert({ list_key: "final_acquire", employee_id: ids.ipasSigner }), "signer list")

    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    matrixId = opened.data
    await clearSeededCostRows(matrixId)
    lineId = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Rescue tripod", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "line")).id
    componentId = (await asSvc(svc().from("costing_components").insert({ tender_line_id: lineId, position: 1, name: "Tripod head", quantity: 1, source: "import" }).select("id").single(), "component")).id
    await deadline(100)

    // Six imported orders: production 8, 9, 10, 11, 12 and one very slow 200 days. Four got as far as customs.
    await imported({ production: 8, shipping: 20, customs: 4, award: 3 })
    await imported({ production: 9, shipping: 20, customs: 4, award: 3 })
    await imported({ production: 10, shipping: 20, customs: 4, award: 3 })
    await imported({ production: 11, shipping: 20, customs: 4, award: 3 })
    await imported({ production: 12, award: 3 })
    await imported({ production: 200 })
    // Left out: a practice SOR's order, a cancelled one, and (for an imported bid) local ones.
    await pastOrder({ steps: { ordered: -300, ready_for_shipment: -1 }, practice: true })
    const cancelled = await pastOrder({ steps: { ordered: -300, ready_for_shipment: -1 } })
    await raw((db) =>
        db.query("update public.ipas set state = 'cancelled', status = null, cancelled_at = now(), cancel_reason = 'test' where id = $1", [cancelled]),
    )
    for (let i = 0; i < 5; i += 1) await pastOrder({ source: "local", steps: { ordered: -50, ready_for_shipment: -48, delivered: -47 } })
})

afterAll(async () => {
    await svc().from("notifications").delete().in("reference_id", sorIds)
    await svc().from("costing_signer_lists").delete().eq("employee_id", ids.ipasSigner)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await purgeIpas(ipasIds)
    // The purge runs with triggers, and so cascades, off.
    await svc().from("costing_bid_time_steps").delete().eq("matrix_id", matrixId)
    await raw((db) => db.query("delete from public.costing_bid_still_time where decision_id in (select id from public.costing_bid_decisions where matrix_id = $1)", [matrixId]))
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("who reads it", () => {
    it("is for whoever reads the Bid Decision, and nobody else", async () => {
        for (const who of ["dealOwner", "ipasSigner", "superAdmin"]) expect((await read(who))?.now?.steps, who).toBeTruthy()
        for (const who of ["outsider", "finance", "ordinary"]) expect(await read(who), who).toBeNull()
    })

    it("gives counts and days only: no other SOR's client, supplier or number", async () => {
        const text = JSON.stringify(await read("dealOwner"))
        for (const secret of [SECRET_CLIENT, SECRET_SUPPLIER, "P9199", ...sorIds.filter((id) => id !== sorId), ...ipasIds]) {
            expect(text).not.toContain(secret)
        }
    })

    it("keeps the helpers and the tables closed to a signed-in person", async () => {
        const client = await clientFor("superAdmin")
        const helper = await client.rpc("_still_time_samples", { p_kind: "import", p_skip: sorId })
        expect(helper.error).toBeTruthy()
        for (const table of ["costing_bid_time_steps", "costing_bid_still_time"]) {
            const { data } = await client.from(table).select("*")
            expect(data ?? [], table).toHaveLength(0)
        }
    })
})

describe("the past orders", () => {
    it("gives the usual and the slow case, so one very slow order does not move the usual", async () => {
        const { now } = await read("dealOwner")
        expect(now.kind).toBe("import")
        expect(now.days_left).toBe(100)
        expect(stepOf(now, "production")).toMatchObject({ orders: 6, usual: 10, slow: 12 })
        expect(stepOf(now, "order")).toMatchObject({ orders: 5, usual: 3, slow: 3 })
    })

    it("has no number under five past orders, and then never says there is enough time", async () => {
        const { now } = await read("dealOwner")
        expect(stepOf(now, "shipping")).toMatchObject({ orders: 4, usual: null, slow: null })
        expect(stepOf(now, "customs")).toMatchObject({ orders: 4, usual: null, slow: null })
        expect(stepOf(now, "delivery")).toMatchObject({ orders: 0, usual: null })
        expect(stepOf(now, "award")).toMatchObject({ orders: 0, done: false, usual: null })
        expect(now.unknown_steps).toBe(4)
        expect(now.verdict).toBe("unknown")
    })

    it("counts local orders for a local bid, with no customs step", async () => {
        await partSource("local")
        const { now } = await read("dealOwner")
        expect(now.kind).toBe("local")
        expect(now.steps.map((s) => s.step)).toEqual(["award", "order", "production", "shipping", "delivery"])
        expect(stepOf(now, "production")).toMatchObject({ orders: 5, usual: 2, slow: 2 })
        expect(stepOf(now, "shipping")).toMatchObject({ orders: 5, usual: 1 })
        await partSource("import")
    })

    it("counts an award already given as done", async () => {
        await raw((db) => db.query("update public.sales_opportunities set date_of_award = $2 where id = $1", [sorId, day(-1)]))
        const { now } = await read("dealOwner")
        expect(stepOf(now, "award").done).toBe(true)
        expect(now.unknown_steps).toBe(3)
        await raw((db) => db.query("update public.sales_opportunities set date_of_award = null where id = $1", [sorId]))
    })

    it("says nothing about time without a delivery deadline", async () => {
        await deadline(null)
        const { now } = await read("dealOwner")
        expect(now.deadline).toBeNull()
        expect(now.verdict).toBeNull()
        await deadline(100)
    })
})

describe("typed days", () => {
    it("need a reason, and are only for people who read the Bid Decision", async () => {
        expect((await type("dealOwner", "shipping", 30, "  "))?.code).toBe("22023")
        expect((await type("dealOwner", "shipping", 1000))?.code).toBe("22023")
        expect((await type("dealOwner", "packing", 3))?.code).toBe("22023")
        for (const who of ["outsider", "finance", "ordinary"]) expect((await type(who, "shipping", 30))?.code, who).toBe("42501")
    })

    it("finish the count, and each change leaves a history line", async () => {
        for (const [step, days] of [["award", 10], ["shipping", 30], ["customs", 5], ["delivery", 2]]) {
            expect(await type("dealOwner", step, days), step).toBeNull()
        }
        const { now } = await read("dealOwner")
        // 10 + 3 + 10 + 30 + 5 + 2, and with the slow production 62.
        expect(now.usual_total).toBe(60)
        expect(now.slow_total).toBe(62)
        expect(now.verdict).toBe("enough")
        expect(stepOf(now, "shipping").typed).toEqual({ days: 30, reason: "We asked the supplier", by: ids.dealOwner })

        await deadline(61)
        expect((await read("dealOwner")).now.verdict).toBe("tight")
        await deadline(59)
        expect((await read("dealOwner")).now.verdict).toBe("not_enough")
        await deadline(100)

        expect(await type("ipasSigner", "shipping", 40, "The vessel moved")).toBeNull()
        const history = await (await clientFor("dealOwner")).rpc("costing_history", { p_opportunity_id: sorId, p_table: "costing_bid_time_steps" })
        expect(history.error).toBeNull()
        const latest = history.data.find((h) => h.detail.new === 40)
        expect(latest.actor_id).toBe(ids.ipasSigner)
        expect(latest.detail).toMatchObject({ step: "shipping", old: 30, new: 40, reason: "The vessel moved", old_reason: "We asked the supplier" })
        expect(history.data).toHaveLength(5)
    })
})

describe("what a decision saw", () => {
    it("is kept with the decision and not worked again", async () => {
        const offered = await (await clientFor("dealOwner")).rpc("costing_set_money", {
            p_table: "costing_tender_line_prices",
            p_row: lineId,
            p_patch: { abc_unit: 1100, final_offer_unit: 1000 },
        })
        expect(offered.error).toBeNull()
        expect((await read("dealOwner")).seen).toBeNull()

        expect((await decide("revise")).error).toBeNull()
        const after = await read("dealOwner")
        expect(after.seen.usual_total).toBe(70)
        expect(stepOf(after.seen, "production")).toMatchObject({ orders: 6, usual: 10 })

        expect(await type("dealOwner", "shipping", null)).toBeNull()
        const later = await read("dealOwner")
        expect(stepOf(later.now, "shipping").typed).toBeNull()
        expect(later.seen).toEqual(after.seen)
    })

    it("takes no more typed days while a Go stands", async () => {
        await asSvc(svc().from("costing_signoffs").insert({ matrix_id: matrixId, role: "evaluation_approved", signed_by: ids.ipasSigner }), "approval")
        expect((await decide("go")).error).toBeNull()
        expect((await type("dealOwner", "shipping", 3))?.code).toBe("22023")
        const now = await read("dealOwner")
        expect(now.can_type).toBe(false)
        expect(now.seen).toBeTruthy()
    })
})
