/**
 * The approval engine on the Bid Decision (#1516, spec #1508, ADR 0057): the shared contract suite with this
 * type's fixture, plus the checks only this type has.
 * 20270102117000_1516_approval_bid_decision.sql
 *
 * Go is the engine's "approved", No-go "declined", Revise "returned". Take back is Unlock (a Go only).
 *
 * The cast: ipasSigner is on the decider list (final_acquire) and is asked; superAdmin may decide too; dealOwner and
 * support are the Deal Team (they read the sheet and hear a No-go or a Revise, but do not decide); ordinary reads nothing.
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
const sheets = new Map() // sor id -> { matrixId, lineId }
const VERDICT = { approved: "go", declined: "no_go", returned: "revise" }
const STATE = { go: "approved", no_go: "declined", revise: "returned" }

const setup = async () => {
    if (saleTypeId) return
    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} BidApproval` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Bid Approval Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    await asSvc(svc().from("costing_signer_lists").upsert({ list_key: "final_acquire", employee_id: ids.ipasSigner }, { onConflict: "list_key,employee_id" }), "decider list")
}

const teardown = async () => {
    if (!saleTypeId) return
    await svc().from("costing_signer_lists").delete().eq("employee_id", ids.ipasSigner).eq("list_key", "final_acquire")
    await svc().from("notifications").delete().in("reference_id", sorIds)
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
    sorIds.length = 0
    sheets.clear()
    saleTypeId = flowId = stageId = undefined
}

/**
 * A sheet ready to decide: one Tender Line with its Final Offer, and the Evaluation of Specification approved (a Go waits for
 * it). `ready: false` leaves the Final Offer out. Returns the SOR id (the record).
 */
const open = async ({ ready = true, evaluated = true } = {}) => {
    const sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, saleTypeId, flowStageId: stageId })
    sorIds.push(sor)
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sor })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    const matrixId = opened.data
    const lineId = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Rescue tripod", quantity: 2, created_by: ids.dealOwner }).select("id").single(), "line")).id
    sheets.set(sor, { matrixId, lineId })
    if (evaluated) await evaluate(sor)
    if (ready) await price(sor, 1000)
    return sor
}
const evaluate = (sor) =>
    asSvc(svc().from("costing_signoffs").insert({ matrix_id: sheets.get(sor).matrixId, role: "evaluation_approved", signed_by: ids.ipasSigner }), "evaluation approval")
const unevaluate = (sor) =>
    asSvc(svc().from("costing_signoffs").delete().eq("matrix_id", sheets.get(sor).matrixId).eq("role", "evaluation_approved"), "remove evaluation approval")
const price = (sor, offer) =>
    asSvc(svc().from("costing_tender_line_prices").upsert({ tender_line_id: sheets.get(sor).lineId, abc_unit: offer + 100, final_offer_unit: offer }, { onConflict: "tender_line_id" }), "price")
const unprice = (sor) => asSvc(svc().from("costing_tender_line_prices").delete().eq("tender_line_id", sheets.get(sor).lineId), "remove price")
const matrixOf = (sor) => sheets.get(sor).matrixId

const decisions = async (sor) =>
    asSvc(svc().from("costing_bid_decisions").select("*").eq("matrix_id", matrixOf(sor)).order("decided_at").order("id"), "decisions")
const live = async (sor) => (await decisions(sor)).find((d) => d.cleared_at === null) ?? null
const bells = async (id, type, recipient) =>
    (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", type).eq("recipient_id", recipient)).data
const engine = async (sor) => {
    const { data: a } = await svc().from("approvals").select("*").eq("type_key", "bid_decision").eq("record_id", sor).order("round")
    const { data: n } = a?.length ? await svc().from("approval_answers").select("*").in("approval_id", a.map((x) => x.id)).order("answered_at") : { data: [] }
    return { approvals: a ?? [], answers: n ?? [] }
}
const answer = (who, sor, a, reason, extra = {}) =>
    rpc(who, "approval_answer", { p_type: "bid_decision", p_record: sor, p_step: "decide", p_answer: a, p_reason: reason, ...extra })
const decide = (who, sor, verdict, reason = "Reason for the decision", extra = {}) =>
    rpc(who, "costing_decide_bid", { p_matrix_id: matrixOf(sor), p_verdict: verdict, p_reason: reason, ...extra })

runApprovalContract({
    typeKey: "bid_decision",
    stepKey: "decide",
    yes: "approved",
    no: "declined",
    yesReason: "Go ahead",
    oldBell: false,
    asked: "ipasSigner",
    notAsked: "ordinary",
    cannotRead: "ordinary",
    canChange: true,
    setup,
    teardown,
    open: () => open(),
    fields: async (sor) => {
        const d = await live(sor)
        return { state: d ? STATE[d.verdict] : "waiting", by: d?.decided_by ?? null, reason: d?.reason ?? null }
    },
    // A Go with no approved evaluation: Apply refuses it, the engine's own checks pass.
    breakApply: (sor) => unevaluate(sor),
    bells: (sor, who) => bells(sor, "BID_DECISION_APPROVAL_NEEDED", ids[who]),
    oldPath: (sor, who, a, reason = "Go ahead") => decide(who, sor, VERDICT[a], reason),
    oldFieldWrite: async (sor) => {
        await asSvc(
            svc().from("costing_bid_decisions").insert({ matrix_id: matrixOf(sor), verdict: "go", reason: "Written directly", decided_by: ids.ipasSigner, final_offer_total: 2000, abc_total: 2200 }),
            "direct decision",
        )
    },
})

describe("Bid Decision through the engine", () => {
    beforeAll(async () => {
        await ensureCastLoaded()
        await setup()
    })
    afterAll(async () => {
        await setMode("bid_decision", "off")
        await purgeEngine("bid_decision")
        await teardown()
    })

    it("opens when every Tender Line has a Final Offer, tells the deciders, and closes and reopens with the sheet", async () => {
        await setMode("bid_decision", "live")
        const sor = await open({ ready: false })
        expect((await engine(sor)).approvals).toHaveLength(0)
        await price(sor, 1000)
        expect((await engine(sor)).approvals.map((a) => a.state)).toEqual(["waiting"])
        expect(await bells(sor, "BID_DECISION_APPROVAL_NEEDED", ids.ipasSigner)).toHaveLength(1)
        expect(await bells(sor, "BID_DECISION_APPROVAL_NEEDED", ids.dealOwner)).toHaveLength(0)
        const { data: rows } = await rpc("ipasSigner", "approval_waiting_for_me", { p_type: "bid_decision" })
        expect(rows.find((r) => r.record_id === sor)).toMatchObject({ type_label: "Bid Decision", step_word: "Decide" })
        // The old page lists the same sheet.
        const { data: pending } = await rpc("ipasSigner", "costing_pending_bid_decisions")
        expect(pending.some((p) => p.matrix_id === matrixOf(sor))).toBe(true)

        // An offer taken away: nothing to decide, the round closes. Put back, a new round opens.
        await unprice(sor)
        expect((await engine(sor)).approvals.map((a) => a.state)).toEqual(["cancelled"])
        await price(sor, 1000)
        expect((await engine(sor)).approvals.map((a) => [a.round, a.state])).toEqual([[1, "cancelled"], [2, "waiting"]])
    })

    it("takes Go, No-go and Revise, each with a reason, and refuses one without", async () => {
        await setMode("bid_decision", "live")
        const sor = await open()
        // No-go and Revise need a reason in the engine's words; a Go needs one too, in the module's.
        for (const a of ["declined", "returned"]) {
            expect((await answer("ipasSigner", sor, a, null)).error?.message).toMatch(/needs a reason/)
        }
        const noReason = await answer("ipasSigner", sor, "approved", null)
        expect(noReason.error?.code).toBe("22023")
        expect(noReason.error?.message).toBe("costing_bid: write the reason for the decision")
        expect(await decisions(sor)).toHaveLength(0)

        for (const [a, verdict] of [["returned", "revise"], ["declined", "no_go"], ["returned", "revise"]]) {
            expect((await answer("ipasSigner", sor, a, `Because ${verdict}`)).error).toBeNull()
            const d = await live(sor)
            expect(d).toMatchObject({ verdict, reason: `Because ${verdict}`, decided_by: ids.ipasSigner })
            expect((await engine(sor)).approvals[0].state).toBe(STATE[verdict])
        }
        expect((await answer("ipasSigner", sor, "approved", "Go ahead")).error).toBeNull()
        expect((await live(sor)).verdict).toBe("go")
        // Every earlier decision is kept, cleared with "Decided again".
        const all = await decisions(sor)
        expect(all.map((d) => d.verdict)).toEqual(["revise", "no_go", "revise", "go"])
        expect(all.slice(0, 3).every((d) => d.cleared_reason === "Decided again")).toBe(true)
        // The deciding is stamped as today.
        expect(Number((await live(sor)).final_offer_total)).toBe(2000)
    })

    it("lets a Super Admin decide, and refuses the Deal Team, in the engine and the old way", async () => {
        await setMode("bid_decision", "live")
        const sor = await open()
        const { data: asked } = await rpc("superAdmin", "approval_waiting_for_me", { p_type: "bid_decision" })
        expect(asked.some((r) => r.record_id === sor)).toBe(true)
        for (const who of ["dealOwner", "support", "ordinary"]) {
            const viaEngine = await answer(who, sor, "returned", "Not mine to decide")
            expect(viaEngine.error?.code, who).toBe("42501")
            expect(viaEngine.error?.message, who).toMatch(/not asked/)
            expect((await decide(who, sor, "revise")).error?.code, who).toBe("42501")
        }
        expect(await decisions(sor)).toHaveLength(0)
        expect((await engine(sor)).answers).toHaveLength(0)
        expect((await answer("superAdmin", sor, "returned", "Look again")).error).toBeNull()
        expect((await live(sor)).decided_by).toBe(ids.superAdmin)
    })

    it("refuses a Go without the evaluation, and any decision without every Final Offer, in the module's own words", async () => {
        await setMode("bid_decision", "live")
        const noEval = await open({ evaluated: false })
        const refused = await answer("ipasSigner", noEval, "approved", "Go ahead")
        expect(refused.error?.message).toBe("costing_bid: approve the Evaluation of Specification first")
        expect(await decisions(noEval)).toHaveLength(0)
        // No-go and Revise do not wait for it.
        expect((await answer("ipasSigner", noEval, "returned", "Revise it")).error).toBeNull()

        // Not ready: the engine has nothing to ask; the old function says why, as today.
        const notReady = await open({ ready: false })
        expect((await answer("ipasSigner", notReady, "returned", "x")).error?.code).toBe("P0002")
        const old = await decide("ipasSigner", notReady, "revise")
        expect(old.error?.code).toBe("22023")
        expect(old.error?.message).toBe("costing_bid: every Tender Line needs a Final Offer before the bid can be decided")
    })

    it("locks the sheet on a Go; unlocking takes it back with a reason, keeps the decision, and it can be decided again", async () => {
        await setMode("bid_decision", "live")
        const sor = await open()
        expect((await answer("ipasSigner", sor, "approved", "Go ahead")).error).toBeNull()
        const locked = await answer("ipasSigner", sor, "returned", "Changed my mind")
        expect(locked.error?.code).toBe("22023")
        expect(locked.error?.message).toBe("costing_bid: the sheet is locked by a Go. Unlock it first")
        expect((await decide("ipasSigner", sor, "no_go")).error?.message).toBe("costing_bid: the sheet is locked by a Go. Unlock it first")
        // A Go taken back needs a reason, from someone who may unlock it.
        expect((await rpc("dealOwner", "costing_unlock_bid", { p_matrix_id: matrixOf(sor), p_reason: "Let me in" })).error?.code).toBe("42501")
        expect((await rpc("ipasSigner", "costing_unlock_bid", { p_matrix_id: matrixOf(sor), p_reason: "  " })).error?.message).toBe("costing_bid: write the reason for unlocking")
        const unlock = await rpc("ipasSigner", "costing_unlock_bid", { p_matrix_id: matrixOf(sor), p_reason: "Price to be checked" })
        expect(unlock.error).toBeNull()
        const [go] = await decisions(sor)
        expect(unlock.data).toBe(go.id)
        expect(go).toMatchObject({ verdict: "go", cleared_reason: "Unlocked: Price to be checked", unlocked_by: ids.ipasSigner })
        const { approvals, answers } = await engine(sor)
        expect(approvals.map((a) => a.state)).toEqual(["waiting"])
        expect(answers).toHaveLength(1)
        expect(answers[0].cleared_reason).toBe("Price to be checked")
        const { data: rows } = await rpc("ipasSigner", "approval_waiting_for_me", { p_type: "bid_decision" })
        expect(rows.some((r) => r.record_id === sor)).toBe(true)
        // Nothing left to unlock.
        expect((await rpc("ipasSigner", "costing_unlock_bid", { p_matrix_id: matrixOf(sor), p_reason: "Again" })).error?.message).toBe("costing_bid: there is no Go to unlock")
        expect((await answer("ipasSigner", sor, "declined", "No-go after all")).error).toBeNull()
        expect((await decisions(sor)).map((d) => d.verdict)).toEqual(["go", "no_go"])
    })

    it("clears a decision when a Final Offer changes, as today, and asks the deciders again", async () => {
        await setMode("bid_decision", "live")
        const sor = await open()
        expect((await answer("ipasSigner", sor, "returned", "Revise the offer")).error).toBeNull()
        expect((await engine(sor)).approvals[0].state).toBe("returned")
        await price(sor, 900)
        const [d] = await decisions(sor)
        expect(d.cleared_reason).toBe("The Final Offer changed")
        expect(await live(sor)).toBeNull()
        const { approvals, answers } = await engine(sor)
        expect(approvals).toHaveLength(1)
        expect(approvals[0].state).toBe("waiting")
        expect(answers).toHaveLength(1)
        expect(answers[0]).toMatchObject({ answer: "returned", reason: "Revise the offer", cleared_reason: "The Final Offer changed" })
        expect(await bells(sor, "BID_DECISION_APPROVAL_NEEDED", ids.ipasSigner)).toHaveLength(2)
        // The new numbers are what a later decision is stamped with.
        expect((await answer("ipasSigner", sor, "approved", "Go ahead")).error).toBeNull()
        expect(Number((await live(sor)).final_offer_total)).toBe(1800)
    })

    it("tells the Deal Team of a No-go and a Revise as today, and of a Go not at all, with no second notice", async () => {
        await setMode("bid_decision", "live")
        const sor = await open()
        const heard = async (who) => (await svc().from("notifications").select("type, title").eq("reference_id", sor).eq("recipient_id", ids[who]).like("type", "%BID%")).data ?? []
        expect((await answer("ipasSigner", sor, "returned", "Revise it")).error).toBeNull()
        expect((await answer("ipasSigner", sor, "declined", "Too dear")).error).toBeNull()
        for (const who of ["dealOwner", "support"]) {
            expect((await heard(who)).map((n) => n.type), who).toEqual(["SOR_BID_DECISION", "SOR_BID_DECISION"])
        }
        expect((await heard("ipasSigner")).map((n) => n.type)).toEqual(["BID_DECISION_APPROVAL_NEEDED"])
        expect((await answer("ipasSigner", sor, "approved", "Go ahead")).error).toBeNull()
        expect((await heard("dealOwner")).map((n) => n.type)).toEqual(["SOR_BID_DECISION", "SOR_BID_DECISION"])
        const { data: answered } = await svc().from("notifications").select("id").eq("reference_id", sor).eq("type", "BID_DECISION_APPROVAL_ANSWERED")
        expect(answered ?? []).toHaveLength(0)
    })

    it("meets the Go lock for the stage condition and the Closed Book as it did", async () => {
        await setMode("bid_decision", "live")
        const sor = await open()
        expect((await answer("ipasSigner", sor, "approved", "Go ahead")).error).toBeNull()
        const { data: read } = await rpc("ipasSigner", "costing_matrix_read", { p_opportunity_id: sor })
        const goRow = (read.tables.costing_bid_decisions ?? []).find((r) => r.cleared_at === null)
        expect(goRow).toMatchObject({ verdict: "go", reason: "Go ahead" })
        // The sheet is locked: a price change is refused by the module's own lock.
        const { error } = await rpc("dealOwner", "costing_set_money", { p_table: "costing_tender_line_prices", p_row: sheets.get(sor).lineId, p_patch: { final_offer_unit: 1 } })
        expect(error).not.toBeNull()
    })

    it("keeps today's functions unchanged while Off and Silent, and the engine follows in Silent", async () => {
        for (const mode of ["off", "silent"]) {
            await setMode("bid_decision", mode)
            const sor = await open()
            expect((await decide("ipasSigner", sor, "revise", "Look again")).error, mode).toBeNull()
            expect((await decide("ipasSigner", sor, "go", "Go ahead")).error, mode).toBeNull()
            expect((await rpc("ipasSigner", "costing_unlock_bid", { p_matrix_id: matrixOf(sor), p_reason: "Unlock" })).error, mode).toBeNull()
            expect((await decisions(sor)).map((d) => [d.verdict, d.cleared_at !== null]), mode).toEqual([["revise", true], ["go", true]])
            const { approvals } = await engine(sor)
            expect(approvals.map((a) => a.state), mode).toEqual(mode === "off" ? [] : ["waiting"])
        }
    })

    it("lets nobody pick block or warn for it", async () => {
        const { error } = await rpc("superAdmin", "approval_set_blocks", { p_type: "bid_decision", p_no_blocks: false })
        expect(error).not.toBeNull()
    })
})
