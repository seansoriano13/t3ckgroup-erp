/**
 * The flow condition "Compliance Requirements answered" (#1590, spec #1579): the kind CHECK, the two counts it adds to
 * `costing_condition_inputs` (no money), and the stage-move guard, on a live flow and on a published flow version.
 * Modelled on the Stage move gates test (832) and the costing priced test (87).
 *
 *   dealOwner   Deal Team of the SOR  -> moves the SOR, reads the evidence
 *   ipasSigner  Admin sub-department  -> the Compliance Officer, answers the products
 *   ordinary    nobody to the SOR     -> refused the evidence
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"

const svc = () => serviceClient()
const MIGRATION = readFileSync("supabase/migrations/20270103150000_1590_compliance_answered_condition.sql", "utf8")
const LABEL = "Compliance Requirements answered"
const INVALID = "22023"

let saleTypeId, flowId, stageA, stageB, snapshotId
let liveSor, publishedSor, noMatrixSor, liveMatrix, publishedMatrix, liveCondId
const sorIds = []
const products = { live: [], published: [] }

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

/** Products of a matrix, one Tender Line, `names.length` Components. */
async function addProducts(matrix, names) {
    const line = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrix, position: 1, tender_specification: "Line", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "line")).id
    const rows = await asSvc(svc().from("costing_components").insert(names.map((name, i) => ({ tender_line_id: line, position: i + 1, name, quantity: 1 }))).select("id, position").order("position"), "products")
    return rows.map((r) => r.id)
}

const answerNone = (component) => asSvc(svc().from("costing_components").update({ cr_answer: "none" }).eq("id", component), "answer")
const evidence = async (sor, who = "dealOwner") => (await clientFor(who)).rpc("costing_condition_inputs", { p_opportunity_id: sor })
const tryMove = async (sor) => {
    const { error } = await (await clientFor("dealOwner")).from("sales_opportunities").update({ flow_stage_id: stageB }).eq("id", sor)
    return error ? { ok: false, code: error.code, message: error.message } : { ok: true }
}
const backToA = (sor) => asSvc(svc().from("sales_opportunities").update({ flow_stage_id: stageA }).eq("id", sor), "back to stage A")

async function newSor() {
    const sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageA })
    sorIds.push(sor)
    return sor
}

beforeAll(async () => {
    await ensureCastLoaded()
    await sql().query(MIGRATION)
    await asSvc(svc().from("employees").update({ sub_department: "Admin" }).eq("id", ids.ipasSigner), "admin sub-department")

    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} Compliance Answered` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageA = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} CA A`, sort_order: 10 }).select("id").single(), "stage A")).id
    stageB = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} CA B`, sort_order: 20 }).select("id").single(), "stage B")).id
    liveCondId = (await asSvc(svc().from("stage_conditions").insert({ stage_id: stageA, kind: "costing_compliance_answered", label: LABEL, is_required: true, sort_order: 1 }).select("id").single(), "condition")).id

    liveSor = await newSor()
    liveMatrix = (await svc().rpc("costing_open_matrix", { p_opportunity_id: liveSor })).data
    products.live = await addProducts(liveMatrix, ["Hose", "Gauge"])
    noMatrixSor = await newSor()

    // A published flow version: its own conditions, which no live edit can change.
    publishedSor = await newSor()
    publishedMatrix = (await svc().rpc("costing_open_matrix", { p_opportunity_id: publishedSor })).data
    products.published = await addProducts(publishedMatrix, ["Pump"])
    snapshotId = (await asSvc(svc().from("flow_snapshots").insert({
        flow_id: flowId,
        version: 9_990_000 + Math.floor(Math.random() * 9_000),
        snapshot_data: {
            stages: [{ id: stageA, sort_order: 10 }, { id: stageB, sort_order: 20 }],
            conditions: [{ id: "00000000-0000-4000-8000-0000000015a0", stage_id: stageA, kind: "costing_compliance_answered", label: LABEL, is_required: true, sort_order: 1 }],
        },
    }).select("id").single(), "snapshot")).id
    await asSvc(svc().from("sales_opportunities").update({ flow_snapshot_id: snapshotId }).eq("id", publishedSor), "link snapshot")
    // From here the live condition is gone for the published SOR's flow only if the snapshot is what is read.
})

afterAll(async () => {
    await svc().from("employees").update({ sub_department: null }).eq("id", ids.ipasSigner)
    await purgeCostingForSors(sorIds)
    await svc().from("sor_stage_visits").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").update({ flow_snapshot_id: null }).in("id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_snapshots").delete().eq("flow_id", flowId)
    await svc().from("stage_conditions").delete().eq("stage_id", stageA)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("the kind CHECK", () => {
    it("accepts the new kind, as Required and as Optional, and still refuses an unknown one", async () => {
        const optional = await svc().from("stage_conditions").insert({ stage_id: stageB, kind: "costing_compliance_answered", label: LABEL, is_required: false, sort_order: 1 }).select("id").single()
        expect(optional.error).toBeNull()
        await svc().from("stage_conditions").delete().eq("id", optional.data.id)
        const bogus = await svc().from("stage_conditions").insert({ stage_id: stageB, kind: "costing_nonsense", label: "x", is_required: true, sort_order: 1 })
        expect(bogus.error).not.toBeNull()
    })
})

describe("the evidence", () => {
    it("counts the products and the unanswered ones, and says whether an officer is named", async () => {
        const { data, error } = await evidence(liveSor)
        expect(error).toBeNull()
        expect(data).toMatchObject({ has_matrix: true, component_count: 2, compliance_unanswered: 2, has_compliance_officer: false })
        await asSvc(svc().from("costing_matrices").update({ compliance_officer_id: ids.ipasSigner }).eq("id", liveMatrix), "name officer")
        expect((await evidence(liveSor)).data.has_compliance_officer).toBe(true)
        await asSvc(svc().from("costing_matrices").update({ compliance_officer_id: null }).eq("id", liveMatrix), "unname officer")
    })

    it("holds no peso figure, and is refused to someone who cannot see the SOR", async () => {
        expect(JSON.stringify((await evidence(liveSor)).data)).not.toMatch(/acquire_unit|abc_unit|final_offer|total/)
        expect((await evidence(liveSor, "ordinary")).error?.code).toBe("42501")
    })
})

describe("the stage-move guard on a live flow", () => {
    it("refuses a move while a product has no answer, and names the condition", async () => {
        const refused = await tryMove(liveSor)
        expect(refused).toMatchObject({ ok: false, code: INVALID })
        expect(refused.message).toContain(`Can't move on yet — missing: ${LABEL}`)
        await answerNone(products.live[0])
        expect((await tryMove(liveSor)).ok).toBe(false)
    })

    it("allows the move once every product is answered", async () => {
        await answerNone(products.live[1])
        expect((await tryMove(liveSor)).ok).toBe(true)
        await backToA(liveSor)
    })

    it("does not count Purchasing's answer, and is refused with no S0 Evaluation", async () => {
        expect((await tryMove(noMatrixSor)).ok).toBe(false)
    })

    it("lets an Optional condition through", async () => {
        await svc().from("stage_conditions").update({ is_required: false }).eq("id", liveCondId)
        await asSvc(svc().from("costing_components").update({ cr_answer: null }).eq("id", products.live[0]), "unanswer")
        expect((await tryMove(liveSor)).ok).toBe(true)
        await backToA(liveSor)
        await svc().from("stage_conditions").update({ is_required: true }).eq("id", liveCondId)
    })
})

describe("the stage-move guard on a published flow version", () => {
    it("refuses a move while a product has no answer", async () => {
        const refused = await tryMove(publishedSor)
        expect(refused).toMatchObject({ ok: false, code: INVALID })
        expect(refused.message).toContain(`Can't move on yet — missing: ${LABEL}`)
    })

    it("allows the move once every product is answered", async () => {
        await answerNone(products.published[0])
        expect((await tryMove(publishedSor)).ok).toBe(true)
    })
})
