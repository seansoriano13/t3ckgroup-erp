/**
 * SA1: the database read a Stage move's direction from canvas order
 * (sort_order). A Stage added out of order sorts before the Stage that leads
 * to it, so a forward move onto it counted as backward and skipped the gates
 * of the Stage being left. Direction now comes from the flow's edges.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
// Another test file re-applies an older guard, so this file applies the
// guard it checks.
const MIGRATION = readFileSync("supabase/migrations/20270115110000_stage_move_direction_from_edges.sql", "utf8")

let saleTypeId, flowId, entryId, biddingId, awardId
let sorId

async function one(query, what) {
    const { data, error } = await query.select("id").single()
    if (error) throw new Error(`${what}: ${error.message}`)
    return data.id
}

beforeAll(async () => {
    await ensureCastLoaded()
    await sql().query(MIGRATION)

    saleTypeId = await one(svc().from("sale_types").insert({ name: `${MARKER} Edge Direction` }), "sale type")
    flowId = await one(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }), "flow")

    // Entry -> Bidding -> Award, Bidding can send back to Entry. Award was
    // added out of order, so it sorts before Bidding.
    entryId = await one(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Entry`, sort_order: 10 }), "entry")
    awardId = await one(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Award`, sort_order: 20 }), "award")
    biddingId = await one(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Bidding`, sort_order: 30 }), "bidding")
    for (const [from, to] of [[entryId, biddingId], [biddingId, awardId], [biddingId, entryId]]) {
        await one(svc().from("flow_edges").insert({ flow_id: flowId, from_stage_id: from, to_stage_id: to }), "edge")
    }

    await one(
        svc().from("stage_conditions").insert({
            stage_id: biddingId,
            kind: "tickbox",
            label: "Bid signed off",
            is_required: true,
            sort_order: 1,
        }),
        "tickbox cond",
    )

    sorId = await makeSor({
        registeredBy: ids.dealOwner,
        dealOwnerId: ids.dealOwner,
        saleTypeId,
        flowStageId: biddingId,
    })
})

afterAll(async () => {
    if (sorId) {
        await svc().from("sales_opportunity_logs").delete().eq("opportunity_id", sorId)
        await svc().from("sor_condition_status").delete().eq("opportunity_id", sorId)
        await svc().from("sor_stage_visits").delete().eq("opportunity_id", sorId)
        await svc().from("sales_opportunities").delete().eq("id", sorId)
    }
    if (biddingId) await svc().from("stage_conditions").delete().eq("stage_id", biddingId)
    if (flowId) await svc().from("flow_edges").delete().eq("flow_id", flowId)
    if (entryId) await svc().from("flow_stages").delete().in("id", [entryId, biddingId, awardId])
    if (flowId) await svc().from("sales_flows").delete().eq("id", flowId)
    if (saleTypeId) await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("sor_guard_stage_move reads direction from the edges (SA1)", () => {
    it("refuses a forward move onto a Stage that sorts earlier while gates are unmet", async () => {
        const client = await clientFor("dealOwner")
        const { data, error } = await client
            .from("sales_opportunities")
            .update({ flow_stage_id: awardId })
            .eq("id", sorId)
            .select("id")

        expect(data).toBeNull()
        expect(error?.code).toBe("22023")
        expect(error.message).toContain("Bid signed off")
    })

    it("still lets the edge that sends a deal back skip the gates", async () => {
        const client = await clientFor("dealOwner")
        const { data, error } = await client
            .from("sales_opportunities")
            .update({ flow_stage_id: entryId })
            .eq("id", sorId)
            .select("flow_stage_id")

        expect(error).toBeNull()
        expect(data?.[0]?.flow_stage_id).toBe(entryId)
    })

    it("agrees with the app's walk on a loop and on an edge it never reaches", async () => {
        const stages = [
            { id: entryId, name: "Entry", sort_order: 10 },
            { id: awardId, name: "Award", sort_order: 20 },
            { id: biddingId, name: "Bidding", sort_order: 30 },
        ]
        const edges = [
            { from_stage_id: entryId, to_stage_id: biddingId },
            { from_stage_id: biddingId, to_stage_id: awardId },
            { from_stage_id: biddingId, to_stage_id: entryId },
        ]
        const ask = async (from, to) => {
            const { rows } = await sql().query("select public.flow_move_is_backward($1::jsonb, $2::jsonb, $3, $4) as b", [
                JSON.stringify(stages),
                JSON.stringify(edges),
                from,
                to,
            ])
            return rows[0].b
        }
        expect(await ask(biddingId, awardId)).toBe(false)
        expect(await ask(biddingId, entryId)).toBe(true)
        expect(await ask(awardId, entryId)).toBeNull()
    })
})
