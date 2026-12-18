/**
 * SA2: Mark as Lost moves the deal through the Stage-move guard, and the guard
 * checked the gates of the Stage being left. A deal stuck on a Stage with an
 * unfilled required field could not be marked Lost, which is exactly when a
 * deal is most likely to be lost. Mark as Lost and Reopen now skip the gates;
 * a plain move onto the Lost Stage still checks them.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
// Other test files re-apply older guards, so this file applies the one it checks.
const MIGRATION = readFileSync("supabase/migrations/20270115110100_mark_lost_skips_stage_gates.sql", "utf8")

const sorIds = []
let saleTypeId, flowId, snapshotId
const stages = {}

async function ok(promise, what) {
    const { data, error } = await promise
    if (error) throw new Error(`Seeding ${what}: ${error.message}`)
    return data
}

beforeAll(async () => {
    await ensureCastLoaded()
    await sql().query(MIGRATION)
    saleTypeId = (await ok(svc().from("sale_types").insert({ name: `${MARKER} Lost Gates` }).select("id").single(), "sale type")).id
    flowId = (await ok(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    const defs = [
        { key: "lead", sort_order: 10 },
        { key: "quoting", sort_order: 20 },
        { key: "won", sort_order: 30 },
        { key: "lost", sort_order: 40, is_terminal: true, terminal_outcome: "lost" },
    ]
    const snapStages = []
    for (const d of defs) {
        const row = await ok(
            svc()
                .from("flow_stages")
                .insert({ flow_id: flowId, name: `${MARKER} ${d.key}`, sort_order: d.sort_order, is_terminal: d.is_terminal ?? false, terminal_outcome: d.terminal_outcome ?? null })
                .select("id, name")
                .single(),
            d.key,
        )
        stages[d.key] = row.id
        snapStages.push({ id: row.id, name: row.name, sort_order: d.sort_order, is_terminal: d.is_terminal ?? false, terminal_outcome: d.terminal_outcome ?? null })
    }
    snapshotId = (
        await ok(
            svc()
                .from("flow_snapshots")
                .insert({
                    flow_id: flowId,
                    version: 1,
                    snapshot_data: {
                        stages: snapStages,
                        edges: [
                            { from_stage_id: stages.lead, to_stage_id: stages.quoting },
                            { from_stage_id: stages.quoting, to_stage_id: stages.won },
                        ],
                        wonStageId: stages.won,
                        stageFields: [
                            {
                                id: "00000000-0000-4000-8000-000000001607",
                                stage_id: stages.quoting,
                                label: "Expected Award Date",
                                source: "sor",
                                sor_field: "expected_award_date",
                                is_required: true,
                                sort_order: 1,
                            },
                        ],
                    },
                    created_by: ids.dealOwner,
                })
                .select("id")
                .single(),
            "snapshot",
        )
    ).id
})

afterAll(async () => {
    const s = svc()
    await s.from("sales_opportunity_logs").delete().in("opportunity_id", sorIds)
    await s.from("sales_opportunities").delete().in("id", sorIds)
    await s.from("flow_snapshots").delete().eq("flow_id", flowId)
    await s.from("flow_stages").delete().eq("flow_id", flowId)
    await s.from("sales_flows").delete().eq("id", flowId)
    await s.from("sale_types").delete().eq("id", saleTypeId)
})

async function dealOnQuoting() {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, closingSalesId: ids.closingSales, saleTypeId, flowStageId: stages.quoting })
    sorIds.push(id)
    await ok(svc().from("sales_opportunities").update({ flow_snapshot_id: snapshotId }).eq("id", id), "snapshot link")
    return id
}

async function stageOf(id) {
    return (await ok(svc().from("sales_opportunities").select("flow_stage_id").eq("id", id).single(), "row")).flow_stage_id
}

describe("Mark as Lost on a Stage with an unfilled required field", () => {
    it("marks the deal Lost", async () => {
        const sor = await dealOnQuoting()
        const client = await clientFor("dealOwner")
        const { error } = await client.rpc("mark_opportunity_lost", { p_opportunity_id: sor, p_reason_code: "NO_BUDGET", p_note: null })
        expect(error).toBeNull()
        expect(await stageOf(sor)).toBe(stages.lost)
    })

    it("reopens it back onto that Stage", async () => {
        const sor = await dealOnQuoting()
        const client = await clientFor("dealOwner")
        expect((await client.rpc("mark_opportunity_lost", { p_opportunity_id: sor, p_reason_code: "NO_BUDGET", p_note: null })).error).toBeNull()
        const { error } = await client.rpc("reopen_opportunity", { p_opportunity_id: sor })
        expect(error).toBeNull()
        expect(await stageOf(sor)).toBe(stages.quoting)
    })

    it("still checks the gates on a plain move onto the Lost Stage", async () => {
        const sor = await dealOnQuoting()
        const client = await clientFor("dealOwner")
        const { error } = await client.from("sales_opportunities").update({ flow_stage_id: stages.lost }).eq("id", sor)
        expect(error?.message).toMatch(/Fill in: Expected Award Date/)
        expect(await stageOf(sor)).toBe(stages.quoting)
    })
})

describe("SA3: the closing salesperson, who can move the Stage but not edit the deal", () => {
    it("can mark the deal Lost and reopen it", async () => {
        const sor = await dealOnQuoting()
        const client = await clientFor("closingSales")
        const lost = await client.rpc("mark_opportunity_lost", { p_opportunity_id: sor, p_reason_code: "NO_RESPONSE", p_note: null })
        expect(lost.error).toBeNull()
        expect(await stageOf(sor)).toBe(stages.lost)
        const back = await client.rpc("reopen_opportunity", { p_opportunity_id: sor })
        expect(back.error).toBeNull()
        expect(await stageOf(sor)).toBe(stages.quoting)
    })

    it("still cannot edit the deal's other fields directly", async () => {
        const sor = await dealOnQuoting()
        const client = await clientFor("closingSales")
        const { error } = await client.from("sales_opportunities").update({ lost_reason: "typed by hand" }).eq("id", sor)
        expect(error?.message).toMatch(/not edit it/)
    })
})
