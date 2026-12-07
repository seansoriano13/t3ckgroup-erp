/**
 * The approval engine on the S0 Evaluation approval (#1514, spec #1508, ADR 0057): the shared contract suite
 * with this type's fixture, plus the checks only this type has.
 * 20270101151400_1514_eval_approval.sql
 *
 * The cast: outsider is on the Evaluation list (and has Purchasing access, so reads the sheet); technical is the
 * Technical in-charge; ordinary reads nothing; ipasSigner decides the bid (final_acquire list); superAdmin sets block or warn.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

const sorIds = []
let saleTypeId, flowId, stageId
const evals = new Map() // sor id -> { matrixId, lineId, componentId }

const setup = async () => {
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} EvalApproval` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Eval Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    await onList("evaluation", "outsider")
    await onList("final_acquire", "ipasSigner")
}
const onList = (listKey, who) =>
    asSvc(svc().from("costing_signer_lists").upsert({ list_key: listKey, employee_id: ids[who] }, { onConflict: "list_key,employee_id" }), `${who} onto ${listKey}`)

const teardown = async () => {
    await svc().from("costing_signer_lists").delete().in("employee_id", [ids.outsider, ids.technical, ids.ipasSigner]).in("list_key", ["evaluation", "final_acquire"])
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await svc().from("notifications").delete().in("reference_id", sorIds)
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
}

/** An S0 Evaluation with the Technical verdict "complies" given (waiting for approval). Returns the SOR id (the record). */
const open = async ({ verdict = "complies" } = {}) => {
    const sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, saleTypeId, flowStageId: stageId })
    sorIds.push(sor)
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sor })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    const matrixId = opened.data
    await asSvc(svc().from("costing_matrices").update({ technical_incharge_id: ids.technical }).eq("id", matrixId), "in-charge")
    const lineId = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Rescue tripod", quantity: 2, created_by: ids.dealOwner }).select("id").single(), "line")).id
    const componentId = (await asSvc(svc().from("costing_components").insert({ tender_line_id: lineId, position: 1, name: "Tripod", quantity: 1, offer_specification: "Tripod 3 m" }).select("id").single(), "component")).id
    evals.set(sor, { matrixId, lineId, componentId })
    if (verdict) await judge(sor, verdict)
    return sor
}
const judge = (sor, verdict) =>
    asSvc(svc().from("costing_components").update({ compliance: verdict, compliance_note: verdict === "deviates" ? "Product remark" : null }).eq("id", evals.get(sor).componentId), "judge")
const matrixOf = (sor) => evals.get(sor).matrixId
const live = async (sor) =>
    (await asSvc(svc().from("costing_signoffs").select("*").eq("matrix_id", matrixOf(sor)).eq("role", "evaluation_approved").is("cleared_at", null), "live sign-off"))[0] ?? null
const bells = async (id, type, recipient) =>
    (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", type).eq("recipient_id", recipient)).data
const engine = async (sor) => {
    const { data: a } = await svc().from("approvals").select("*").eq("type_key", "eval_approval").eq("record_id", sor).order("round")
    const { data: n } = a?.length ? await svc().from("approval_answers").select("*").in("approval_id", a.map((x) => x.id)).order("answered_at") : { data: [] }
    return { approvals: a ?? [], answers: n ?? [] }
}

runApprovalContract({
    typeKey: "eval_approval",
    stepKey: "approve",
    yes: "approved",
    no: null,
    oldBell: false,
    asked: "outsider",
    notAsked: "ordinary",
    cannotRead: "ordinary",
    canChange: false,
    setup,
    teardown,
    open: () => open(),
    fields: async (sor) => {
        const s = await live(sor)
        return { state: s ? "approved" : "waiting", by: s?.signed_by ?? null, reason: null }
    },
    // A deviation with no Technical note: Apply refuses it, the engine's own checks pass.
    breakApply: (sor) => judge(sor, "deviates"),
    bells: (sor, who) => bells(sor, "EVALUATION_APPROVAL_NEEDED", ids[who]),
    oldPath: (sor, who) => rpc(who, "costing_sign", { p_matrix_id: matrixOf(sor), p_role: "evaluation_approved" }),
    oldFieldWrite: async (sor) => {
        const { error } = await svc().from("costing_signoffs").insert({ matrix_id: matrixOf(sor), role: "evaluation_approved", signed_by: ids.outsider, signature_declined: true })
        if (error) throw error
    },
})

describe("S0 Evaluation approval through the engine", () => {
    beforeAll(async () => {
        await ensureCastLoaded()
        await setup()
    })
    afterAll(async () => {
        await setMode("eval_approval", "off")
        await purgeEngine("eval_approval")
        await teardown()
        await svc().from("approval_types").update({ no_blocks: true }).eq("key", "eval_approval")
    })

    it("opens when the Technical verdict is given, and tells the Evaluation list, not the in-charge", async () => {
        await setMode("eval_approval", "live")
        const sor = await open({ verdict: null })
        expect((await engine(sor)).approvals).toHaveLength(0)
        await judge(sor, "complies")
        const { approvals } = await engine(sor)
        expect(approvals.map((a) => a.state)).toEqual(["waiting"])
        expect(await bells(sor, "EVALUATION_APPROVAL_NEEDED", ids.outsider)).toHaveLength(1)
        expect(await bells(sor, "EVALUATION_APPROVAL_NEEDED", ids.technical)).toHaveLength(0)
        const { data: rows } = await rpc("outsider", "approval_waiting_for_me", { p_type: "eval_approval" })
        expect(rows.find((r) => r.record_id === sor)).toMatchObject({ type_label: "S0 Evaluation approval", step_word: "Approve" })
    })

    it("never asks the Technical in-charge, even on the list, and refuses them", async () => {
        await setMode("eval_approval", "live")
        await onList("evaluation", "technical")
        try {
            const sor = await open()
            const { data: rows } = await rpc("technical", "approval_waiting_for_me", { p_type: "eval_approval" })
            expect((rows ?? []).some((r) => r.record_id === sor)).toBe(false)
            const { error } = await rpc("technical", "approval_answer", { p_type: "eval_approval", p_record: sor, p_step: "approve", p_answer: "approved" })
            expect(error?.code).toBe("42501")
            expect((await rpc("technical", "costing_sign", { p_matrix_id: matrixOf(sor), p_role: "evaluation_approved" })).error?.code).toBe("42501")
            expect(await live(sor)).toBeNull()
        } finally {
            await svc().from("costing_signer_lists").delete().eq("list_key", "evaluation").eq("employee_id", ids.technical)
        }
    })

    it("refuses a deviation with no Technical note, in the module's own words", async () => {
        await setMode("eval_approval", "live")
        const sor = await open({ verdict: "deviates" })
        const { error } = await rpc("outsider", "approval_answer", { p_type: "eval_approval", p_record: sor, p_step: "approve", p_answer: "approved" })
        expect(error?.message).toBe("costing_sign: a deviation needs the Technical note first")
        expect(await live(sor)).toBeNull()
    })

    it("clears with its reason kept when a change clears it today, and waits again", async () => {
        await setMode("eval_approval", "live")
        const sor = await open()
        expect((await rpc("outsider", "approval_answer", { p_type: "eval_approval", p_record: sor, p_step: "approve", p_answer: "approved" })).error).toBeNull()
        expect(await live(sor)).not.toBeNull()
        // The change that clears it today: a Tender Specification changes.
        await asSvc(svc().from("costing_tender_lines").update({ tender_specification: "Rescue tripod, 4 m" }).eq("id", evals.get(sor).lineId), "change")
        expect(await live(sor)).toBeNull()
        const { approvals, answers } = await engine(sor)
        expect(approvals).toHaveLength(1)
        expect(approvals[0].state).toBe("waiting")
        expect(answers).toHaveLength(1)
        expect(answers[0].cleared_at).not.toBeNull()
        expect(answers[0].cleared_reason).toBe("A Tender Specification changed")
        const { data: rows } = await rpc("outsider", "approval_waiting_for_me", { p_type: "eval_approval" })
        expect(rows.some((r) => r.record_id === sor)).toBe(true)
        expect(await bells(sor, "EVALUATION_APPROVAL_NEEDED", ids.outsider)).toHaveLength(2)
        // It can be approved again.
        expect((await rpc("outsider", "approval_answer", { p_type: "eval_approval", p_record: sor, p_step: "approve", p_answer: "approved" })).error).toBeNull()
        expect((await engine(sor)).approvals[0].state).toBe("approved")
    })

    it("opens a new round when the verdict goes away and comes back", async () => {
        await setMode("eval_approval", "live")
        const sor = await open()
        await judge(sor, null)
        expect((await engine(sor)).approvals.map((a) => a.state)).toEqual(["cancelled"])
        await judge(sor, "complies")
        expect((await engine(sor)).approvals.map((a) => [a.round, a.state])).toEqual([[1, "cancelled"], [2, "waiting"]])
    })

    it("meets the stage condition and lets a Go through once approved through the engine", async () => {
        await setMode("eval_approval", "live")
        const sor = await open()
        await asSvc(svc().from("costing_tender_line_prices").insert({ tender_line_id: evals.get(sor).lineId, abc_unit: 1100, final_offer_unit: 1000 }), "price")
        const go = (extra = {}) => rpc("ipasSigner", "costing_decide_bid", { p_matrix_id: matrixOf(sor), p_verdict: "go", p_reason: "Go", ...extra })
        expect((await go()).error?.message).toBe("costing_bid: approve the Evaluation of Specification first")
        expect((await rpc("outsider", "approval_answer", { p_type: "eval_approval", p_record: sor, p_step: "approve", p_answer: "approved" })).error).toBeNull()
        const { data: inputs } = await rpc("outsider", "costing_condition_inputs", { p_opportunity_id: sor })
        expect(inputs.evaluation_approved).toBe(true)
        expect((await go()).error).toBeNull()
    })

    it("blocks a Go by default; set to warn, a Go asks first, then goes and says so", async () => {
        await setMode("eval_approval", "live")
        const sor = await open()
        await asSvc(svc().from("costing_tender_line_prices").insert({ tender_line_id: evals.get(sor).lineId, abc_unit: 1100, final_offer_unit: 1000 }), "price")
        const go = (extra = {}) => rpc("ipasSigner", "costing_decide_bid", { p_matrix_id: matrixOf(sor), p_verdict: "go", p_reason: "Go anyway", ...extra })
        // Blocks, and a confirmation does not get round it.
        expect((await go({ p_go_without_approval: true })).error?.code).toBe("22023")
        // Only a Super Admin may set it.
        expect((await rpc("ipasSigner", "approval_set_blocks", { p_type: "eval_approval", p_no_blocks: false })).error?.code).toBe("42501")
        expect((await rpc("superAdmin", "approval_set_blocks", { p_type: "eval_approval", p_no_blocks: false })).error).toBeNull()
        // Warn: asks first (nothing saved), then goes through with the Go recorded as without approval.
        const asked = await go()
        expect(asked.error?.code).toBe("22023")
        expect(asked.error?.message).toMatch(/Confirm to take the Go anyway/)
        expect((await svc().from("costing_bid_decisions").select("id").eq("matrix_id", matrixOf(sor))).data).toHaveLength(0)
        expect((await go({ p_go_without_approval: true })).error).toBeNull()
        const { data: d } = await svc().from("costing_bid_decisions").select("verdict, evaluation_waived").eq("matrix_id", matrixOf(sor)).is("cleared_at", null)
        expect(d).toEqual([{ verdict: "go", evaluation_waived: true }])
    })

    it("keeps blocking a Go while Off or Silent, whatever block or warn says", async () => {
        await svc().from("approval_types").update({ no_blocks: false }).eq("key", "eval_approval")
        for (const mode of ["off", "silent"]) {
            await setMode("eval_approval", mode)
            const sor = await open()
            await asSvc(svc().from("costing_tender_line_prices").insert({ tender_line_id: evals.get(sor).lineId, abc_unit: 1100, final_offer_unit: 1000 }), "price")
            const { error } = await rpc("ipasSigner", "costing_decide_bid", { p_matrix_id: matrixOf(sor), p_verdict: "go", p_reason: "Go", p_go_without_approval: true })
            expect(error?.code, mode).toBe("22023")
        }
        await svc().from("approval_types").update({ no_blocks: true }).eq("key", "eval_approval")
    })

    it("lets nobody turn the step off, and only a Super Admin pick block or warn", async () => {
        const { error } = await rpc("superAdmin", "approval_set_step", { p_type: "eval_approval", p_step: "approve", p_enabled: false, p_people_needed: 1 })
        expect(error?.code).toBe("42501")
    })
})
