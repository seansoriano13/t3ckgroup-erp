/**
 * Similar finished contracts on the Bid Decision (#1991, spec #1989): only SORs the viewer may open, amounts and
 * the order only from values they see, finished and won only, and "Not similar" / added by hand with their history.
 *
 * The cast: dealOwner is the Deal Team of the bid and of the past SORs registered to them (full access there).
 * ipasSigner is on the Final Acquire list: they read the Bid Decision and are only a participant on a past SOR
 * that has an S0 Evaluation. outsider, finance and ordinary have no Bid Decision here.
 *
 * Names and product words are made up, so no other test's SOR can look similar.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors, clearSeededCostRows } from "./support/costing.js"

const svc = () => serviceClient()
const run = Date.now()
const BID_VALUE = 125000
const CLIENT = `${MARKER} Similar Client ${run}`
const sorIds = []
let saleTypeId, flowId, stageId, bidId, matrixId

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
// Past SORs are written with triggers off: their own rules are tested elsewhere.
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

/** A past SOR: won and finished unless told otherwise, with a title nothing else shares. */
async function past({ title, client = CLIENT, by = ids.dealOwner, value = 9000000, awarded = "2025-01-10", status = "CLOSED_WON", practice = false, evaluation = false, product = null, productName = null }) {
    const id = await makeSor({ registeredBy: by, companyName: client })
    sorIds.push(id)
    await raw(async (db) => {
        await db.query(
            `update public.sales_opportunities
                set project_title = $2, expected_value = $3, date_of_award = $4, status = $5, is_scratch = $6
              where id = $1`,
            [id, title ?? `Zq${sorIds.length}x${run}`, value, awarded, status, practice],
        )
        if (product || productName) {
            await db.query(
                "insert into public.sales_opportunity_items (opportunity_id, product_name, odoo_product_id) values ($1, $2, $3)",
                [id, productName ?? `Zp${sorIds.length}`, product],
            )
        }
        if (evaluation) await db.query("insert into public.costing_matrices (opportunity_id) values ($1)", [id])
    })
    return id
}

const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const read = async (who) => {
    const { data, error } = await rpc(who, "costing_similar_contracts", { p_opportunity_id: bidId })
    if (error) throw new Error(`costing_similar_contracts as ${who}: ${error.message}`)
    return data
}
const listed = (answer) => answer.items.map((i) => i.id)
const item = (answer, id) => answer.items.find((i) => i.id === id)
const mark = async (who, id, action) =>
    (await rpc(who, "costing_similar_mark", { p_opportunity_id: bidId, p_similar_id: id, p_action: action })).error
const search = async (who, term) => (await rpc(who, "costing_similar_search", { p_opportunity_id: bidId, p_term: term })).data
const lines = async () =>
    (await sql().query("select opportunity_id, action, actor_id, created_at from public.costing_bid_similar_events where matrix_id = $1 order by created_at", [matrixId])).rows

let near, far, closedToDeal, shared, lost, open, practice

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    await asSvc(svc().from("crm_pipeline_stages").upsert({ code: "LEAD", label: "Lead", sort_order: 10, is_lost: false }, { onConflict: "code" }), "stage code")
    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} Similar ${run}` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Similar Stage`, sort_order: 10 }).select("id").single(), "stage")).id

    bidId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId, companyName: CLIENT })
    sorIds.push(bidId)
    await raw((db) => db.query("update public.sales_opportunities set project_title = 'Glimmerfax' where id = $1", [bidId]))
    await asSvc(svc().from("costing_signer_lists").insert({ list_key: "final_acquire", employee_id: ids.ipasSigner }), "signer list")
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: bidId })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    matrixId = opened.data
    await clearSeededCostRows(matrixId)
    await asSvc(
        svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Vantorak tripod", quantity: 1, odoo_product_id: 990771, created_by: ids.dealOwner }),
        "line",
    )

    // Same client. `far` was awarded later, so without amounts it comes first.
    near = await past({ value: BID_VALUE + 5000, awarded: "2025-01-10", evaluation: true })
    far = await past({ awarded: "2025-06-10", evaluation: true })
    closedToDeal = await past({ by: ids.support, evaluation: true, awarded: "2024-01-10" })
    // Another client, the same Odoo product and a shared word. Only the Super Admin and the Deal Team open it.
    shared = await past({ client: `${MARKER} Another ${run}`, product: 990771, productName: "Vantorak stand", awarded: "2023-01-10" })
    lost = await past({ status: "CLOSED_LOST" })
    open = await past({ status: "LEAD" })
    practice = await past({ practice: true })
})

afterAll(async () => {
    await svc().from("costing_signer_lists").delete().eq("employee_id", ids.ipasSigner)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    // The purge runs with triggers, and so cascades, off.
    await raw(async (db) => {
        await db.query("delete from public.costing_bid_similar_events where matrix_id = $1", [matrixId])
        await db.query("delete from public.repairs where opportunity_id = any($1)", [sorIds])
        await db.query("delete from public.delivery_check_lines where check_id in (select id from public.delivery_checks where opportunity_id = any($1))", [sorIds])
        await db.query("delete from public.delivery_checks where opportunity_id = any($1)", [sorIds])
        await db.query("delete from public.sales_opportunity_items where opportunity_id = any($1)", [sorIds])
    })
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await sql().query("delete from public.client_companies where name like $1", [`%${run}`])
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("what is listed", () => {
    it("is for whoever reads the Bid Decision, and nobody else", async () => {
        for (const who of ["outsider", "finance", "ordinary"]) {
            expect(await read(who), who).toBeNull()
            expect(await search(who, "Zq"), who).toEqual([])
            expect(await mark(who, near, "hidden"), who).toBeTruthy()
        }
        expect(await lines()).toEqual([])
    })

    it("lists only finished, won SORs the viewer may open, with why", async () => {
        const answer = await read("dealOwner")
        // Same product and word (7) over same client and size (6) over same client (4).
        expect(listed(answer)).toEqual([shared, near, far])
        for (const id of [bidId, closedToDeal, lost, open, practice]) expect(JSON.stringify(answer)).not.toContain(id)
        expect(item(answer, near).reasons).toMatchObject({ client: true, size: true })
        expect(item(answer, shared).reasons).toMatchObject({ client: false, products: ["Vantorak tripod"], words: ["vantorak"] })
    })

    it("sends no amount, and takes neither the size nor the order from one, to a viewer who does not see it", async () => {
        const answer = await read("ipasSigner")
        // Participant on the three with an S0 Evaluation: by award date, although `near` is the one of similar size.
        expect(listed(answer)).toEqual([far, near, closedToDeal])
        for (const row of answer.items) {
            expect(row).not.toHaveProperty("amount")
            expect(row.reasons.size).toBe(false)
        }
        expect(item(await read("dealOwner"), near).amount).toBe(BID_VALUE + 5000)
    })

    it("lists at most five", async () => {
        const extra = []
        for (let i = 0; i < 6; i += 1) extra.push(await past({ by: ids.support, awarded: "2022-01-10" }))
        expect((await read("superAdmin")).items).toHaveLength(5)
        await raw((db) => db.query("update public.sales_opportunities set is_deleted = true where id = any($1)", [extra]))
    })

    it("says how long it took against its deadline, and what came back or was missing", async () => {
        await raw(async (db) => {
            await db.query("update public.sales_opportunities set date_of_delivery = '2025-03-01' where id = $1", [near])
            const { rows } = await db.query(
                `insert into public.delivery_checks (opportunity_id, trip, state, saved_at, missing_note)
                 values ($1, 1, 'missing', '2025-02-20 10:00+08', 'One strap short'), ($1, 2, 'all_set', '2025-03-04 10:00+08', null)
                 returning id, trip`,
                [near],
            )
            await db.query(
                `insert into public.delivery_check_lines (check_id, kind, description, promised, going, missing)
                 values ($1, 'product', 'Zorb strap', 1, 1, true)`,
                [rows.find((r) => r.trip === 1).id],
            )
            await db.query("insert into public.repairs (opportunity_id, product, fault) values ($1, 'Zorb winch', 'Cracked drum')", [near])
        })
        expect(item(await read("dealOwner"), near)).toMatchObject({
            done_on: "2025-03-04",
            deadline: "2025-03-01",
            days_taken: 53,
            days_late: 3,
            came_back: [{ product: "Zorb winch", fault: "Cracked drum", state: "open" }],
            missing: ["One strap short", "Zorb strap"],
        })
        // A participant may not read either, so is told nothing about them (not "nothing came back").
        expect(item(await read("ipasSigner"), near)).toMatchObject({ came_back: null, missing: null })
    })
})

describe("Not similar, and added by hand", () => {
    it("is kept for the bid with who and when, leaves a history line, and can be undone", async () => {
        expect(await mark("dealOwner", far, "hidden")).toBeNull()
        expect(await mark("dealOwner", far, "hidden")).toBeNull()
        let answer = await read("dealOwner")
        expect(listed(answer)).not.toContain(far)
        expect(answer.hidden.map((h) => h.id)).toEqual([far])
        expect(answer.hidden[0].by).toBeTruthy()
        expect(await lines()).toEqual([expect.objectContaining({ opportunity_id: far, action: "hidden", actor_id: ids.dealOwner })])

        expect(await mark("dealOwner", far, "shown")).toBeNull()
        answer = await read("dealOwner")
        expect(listed(answer)).toContain(far)
        expect(answer.hidden).toEqual([])
        expect(answer.history.map((h) => h.action)).toEqual(["shown", "hidden"])
    })

    it("adds only what the person may open, and shows it only to those who may", async () => {
        const alike = await past({ client: `${MARKER} Unrelated ${run}`, by: ids.support, evaluation: true, title: `Quorble${run}` })
        expect((await mark("dealOwner", alike, "added"))?.message).toContain("can't be used")
        expect(await mark("dealOwner", lost, "added")).toBeTruthy()
        expect(await mark("dealOwner", bidId, "added")).toBeTruthy()
        expect(await search("dealOwner", `Quorble${run}`)).toEqual([])
        expect((await search("ipasSigner", `Quorble${run}`)).map((r) => r.id)).toEqual([alike])

        expect(await mark("ipasSigner", alike, "added")).toBeNull()
        expect(listed(await read("ipasSigner"))[0]).toBe(alike)
        expect(item(await read("ipasSigner"), alike).added.by).toBeTruthy()
        // Nothing tells the Deal Team that it exists: not the list, the hidden ones or the history.
        expect(JSON.stringify(await read("dealOwner"))).not.toContain(alike)
        expect(JSON.stringify(await read("dealOwner"))).not.toContain(`Quorble${run}`)

        expect(await mark("ipasSigner", alike, "removed")).toBeNull()
        expect(listed(await read("ipasSigner"))).not.toContain(alike)
        expect((await lines()).filter((l) => l.opportunity_id === alike).map((l) => l.action)).toEqual(["added", "removed"])
    })

    it("keeps the helpers and the table closed to a signed-in person", async () => {
        const client = await clientFor("superAdmin")
        for (const [name, args] of [["_similar_item", { p_opportunity_id: near, p_full: true }], ["_similar_done_on", { p_opportunity_id: near }]]) {
            expect((await client.rpc(name, args)).error, name).toBeTruthy()
        }
        const { data } = await client.from("costing_bid_similar_events").select("*")
        expect(data ?? []).toHaveLength(0)
    })
})

describe("nothing similar", () => {
    it("answers with an empty list", async () => {
        await raw((db) => db.query("update public.sales_opportunities set is_deleted = true where id = any($1)", [sorIds.filter((id) => id !== bidId)]))
        expect((await read("dealOwner")).items).toEqual([])
    })
})
