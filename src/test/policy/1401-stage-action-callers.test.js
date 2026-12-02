/**
 * Stage-action functions check the caller: signed-out callers are refused,
 * callers with no access to the SOR are refused, and the actor is always the
 * signed-in person.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

let saleTypeId, flowId, stageId, actionId, conditionId, sorId
const runIds = []
const svc = () => serviceClient()

beforeAll(async () => {
    await ensureCastLoaded()
    const saleType = await svc().from("sale_types").insert({ name: `${MARKER} Callers` }).select("id").single()
    if (saleType.error) throw new Error(saleType.error.message)
    saleTypeId = saleType.data.id
    const flow = await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()
    if (flow.error) throw new Error(flow.error.message)
    flowId = flow.data.id
    const stage = await svc()
        .from("flow_stages")
        .insert({ flow_id: flowId, name: `${MARKER} Stage`, sort_order: 1, is_terminal: false })
        .select("id")
        .single()
    if (stage.error) throw new Error(stage.error.message)
    stageId = stage.data.id
    const action = await svc().from("flow_stage_actions").insert({ stage_id: stageId, kind: "create_individual_task" }).select("id").single()
    if (action.error) throw new Error(action.error.message)
    actionId = action.data.id
    const cond = await svc()
        .from("stage_conditions")
        .insert({ stage_id: stageId, kind: "tickbox", label: `${MARKER} ok`, is_required: false })
        .select("id")
        .single()
    if (cond.error) throw new Error(cond.error.message)
    conditionId = cond.data.id
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
})

afterAll(async () => {
    await svc().from("sor_condition_status").delete().eq("opportunity_id", sorId)
    await svc().from("sor_action_runs").delete().eq("opportunity_id", sorId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    await svc().from("stage_conditions").delete().eq("id", conditionId)
    await svc().from("flow_stage_actions").delete().eq("id", actionId)
    await svc().from("flow_stages").delete().eq("id", stageId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

/** A fresh pending run on the SOR whose Decider is the deal owner. */
async function pendingRun() {
    await svc().from("sor_action_runs").delete().eq("opportunity_id", sorId)
    const { data, error } = await svc()
        .from("sor_action_runs")
        .insert({
            opportunity_id: sorId,
            stage_id: stageId,
            action_id: actionId,
            decider: [{ type: "employee", id: ids.dealOwner }],
        })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    runIds.push(data.id)
    return data.id
}

const outcomeOf = async (runId) =>
    (await svc().from("sor_action_runs").select("outcome, decided_by").eq("id", runId).single()).data

describe("signed out", () => {
    it("is refused on decide, finish and begin", async () => {
        const runId = await pendingRun()
        const anon = anonymousClient()
        const decide = await anon.rpc("sor_decide_action_run", { p_run_id: runId, p_decision: "skip", p_actor_id: ids.dealOwner })
        const finish = await anon.rpc("sor_finish_action_run", { p_run_id: runId, p_outcome: "failed" })
        const begin = await anon.rpc("sor_begin_action_run", { p_opportunity_id: sorId, p_stage_id: stageId, p_action_id: actionId })
        expect(decide.error?.code).toBe("42501")
        expect(finish.error?.code).toBe("42501")
        expect(begin.error?.code).toBe("42501")
        expect((await outcomeOf(runId)).outcome).toBe("pending")
    })
})

describe("signed in without access to the SOR", () => {
    it("cannot finish a run", async () => {
        const runId = await pendingRun()
        const outsider = await clientFor("outsider")
        const { error } = await outsider.rpc("sor_finish_action_run", { p_run_id: runId, p_outcome: "failed" })
        expect(error?.code).toBe("42501")
        expect((await outcomeOf(runId)).outcome).toBe("pending")
    })

    it("cannot decide as someone else", async () => {
        const runId = await pendingRun()
        const outsider = await clientFor("outsider")
        const { error } = await outsider.rpc("sor_decide_action_run", { p_run_id: runId, p_decision: "skip", p_actor_id: ids.dealOwner })
        expect(error?.code).toBe("42501")
        expect((await outcomeOf(runId)).outcome).toBe("pending")
    })
})

describe("the Decider", () => {
    it("can decide as themselves, and the decision is stamped with them", async () => {
        const runId = await pendingRun()
        const owner = await clientFor("dealOwner")
        const { error } = await owner.rpc("sor_decide_action_run", { p_run_id: runId, p_decision: "skip", p_actor_id: ids.dealOwner })
        expect(error).toBeNull()
        const row = await outcomeOf(runId)
        expect(row.outcome).toBe("skipped")
        expect(row.decided_by).toBe(ids.dealOwner)
    })

    it("can decide with no actor given", async () => {
        const runId = await pendingRun()
        const owner = await clientFor("dealOwner")
        const { error } = await owner.rpc("sor_decide_action_run", { p_run_id: runId, p_decision: "skip", p_actor_id: null })
        expect(error).toBeNull()
        expect((await outcomeOf(runId)).decided_by).toBe(ids.dealOwner)
    })
})

describe("sor_certify_condition", () => {
    const args = (actor) => ({ p_opportunity_id: sorId, p_condition_id: conditionId, p_stage_id: stageId, p_actor_id: actor })

    it("refuses a caller with no access to the SOR", async () => {
        const outsider = await clientFor("outsider")
        const { error } = await outsider.rpc("sor_certify_condition", args(ids.outsider))
        expect(error?.code).toBe("42501")
    })

    it("refuses ticking as someone else", async () => {
        const owner = await clientFor("dealOwner")
        const { error } = await owner.rpc("sor_certify_condition", args(ids.ordinary))
        expect(error?.code).toBe("42501")
    })

    it("lets a caller with access tick as themselves", async () => {
        const owner = await clientFor("dealOwner")
        const { data, error } = await owner.rpc("sor_certify_condition", args(ids.dealOwner))
        expect(error).toBeNull()
        expect(data[0].satisfied_by).toBe(ids.dealOwner)
    })
})
