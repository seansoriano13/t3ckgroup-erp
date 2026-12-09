/**
 * Group Task rating and HR verification through the approval engine (#1522, spec #1508, ADR 0057): the shared
 * contract suite for the type, plus the checks only Group Tasks have. The same answer leaves the same Group
 * Task, members and history lines as the old path (the rating function, and HR's direct writes).
 * 20270102112000_1522_approval_group_task.sql, and the panel's read 20270102121000_1526_approval_group_task_ratings.sql
 *
 * NOTE: written without a local database; the first run is the PR check. Cast: hr created the Group Task (HR sees
 * only the Group Tasks they are on, so the old path's direct writes need that); ordinary is its Evaluator;
 * support and dealOwner are members; head may manage Group Tasks; outsider is nobody.
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"
import { MARKER } from "./support/rows.js"

const TYPE = "group_task"
const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const created = []

/**
 * A Group Task made by `createdBy`, evaluated by `evaluator`, with a member per entry of `members`.
 * It is made ACTIVE and moved to `status` after its members exist, as the Group Tasks page does.
 */
const seed = async (status = "AWAITING_EVALUATION", { createdBy = "hr", evaluator = "ordinary", members = ["support", "dealOwner"], graded = false } = {}) => {
    const { data, error } = await svc().from("committee_tasks").insert({
        title: `${MARKER} Trade show stand`, description: `${MARKER} Seeded by the policy tier`,
        created_by: ids[createdBy], evaluator_id: evaluator ? ids[evaluator] : null,
    }).select("id").single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    const memberIds = []
    for (const who of members) {
        const m = await svc().from("committee_task_members").insert({
            committee_task_id: data.id, employee_id: ids[who], task_description: `${MARKER} ${who}`, status: "DONE",
            ...(graded ? { grade: 4, rated_by: ids[evaluator ?? createdBy], rated_at: new Date().toISOString() } : {}),
        }).select("id").single()
        if (m.error) throw new Error(m.error.message)
        memberIds.push(m.data.id)
    }
    if (status !== "ACTIVE") {
        const up = await svc().from("committee_tasks").update({ status, awaiting_evaluation_at: new Date().toISOString() }).eq("id", data.id)
        if (up.error) throw new Error(up.error.message)
    }
    return { id: data.id, members: memberIds }
}
const row = async (id) => (await svc().from("committee_tasks").select("*").eq("id", id).single()).data
const memberRows = async (id) => (await svc().from("committee_task_members").select("*").eq("committee_task_id", id).order("created_at")).data ?? []
const logs = async (id) => (await svc().from("committee_task_logs").select("*").eq("committee_task_id", id).order("created_at")).data ?? []
const activity = async (id) => (await svc().from("committee_task_activity").select("*").eq("task_id", id).order("created_at")).data ?? []
const rounds = async (id) => (await svc().from("approvals").select("*").eq("type_key", TYPE).eq("record_id", id).order("round")).data ?? []
const answersOf = async (approvalId) => (await svc().from("approval_answers").select("*").eq("approval_id", approvalId).order("answered_at")).data ?? []
const answer = (who, id, step, a, reason = null, detail = {}) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: step, p_answer: a, p_reason: reason, p_detail: detail })
const rate = (who, id, memberIds, grade = 4, remarks = null) =>
    answer(who, id, "rate", "approved", null, { ratings: memberIds.map((member_id) => ({ member_id, grade, grade_remarks: remarks })) })
const waitingFor = async (who, id) =>
    ((await rpc(who, "approval_waiting_for_me", { p_type: TYPE })).data ?? []).some((r) => r.record_id === id)
const check = async (id) =>
    ((await svc().rpc("approval_agreement_check", { p_type: TYPE })).data ?? []).filter((r) => r.record_id === id)

// What the old path writes: the evaluator's rating function, then HR's direct writes (the guards read the signed-in person).
const oldRate = (who, id, memberIds, grade = 4) =>
    rpc(who, "group_task_rate_members", { p_group_task_id: id, p_ratings: memberIds.map((member_id) => ({ member_id, grade, grade_remarks: null })) })
const oldVerify = async (id, who = "hr", remarks = "") =>
    (await clientFor(who)).from("committee_tasks").update({
        status: "HR_VERIFIED", hr_verified: true, hr_verified_at: new Date().toISOString(), hr_verified_by: ids[who], hr_remarks: remarks,
    }).eq("id", id).select("id")
const oldReturn = async (id, who, reason) => {
    const c = await clientFor(who)
    for (const m of await memberRows(id)) {
        const r = await c.from("committee_task_members").update({ status: "PENDING", grade: null, grade_remarks: null, rated_at: null, rated_by: null }).eq("id", m.id)
        if (r.error) return { error: r.error }
    }
    const t = await c.from("committee_tasks").update({ status: "ACTIVE", hr_remarks: reason }).eq("id", id)
    if (t.error) return { error: t.error }
    return c.from("committee_task_logs").insert({ committee_task_id: id, action: "HR_REJECTED", details: { remarks: reason }, actor_id: ids[who] })
}

const cleanUp = async () => {
    const ours = created.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await svc().from("committee_task_activity").delete().in("task_id", ours)
        await svc().from("committee_task_logs").delete().in("committee_task_id", ours)
        await svc().from("committee_task_members").delete().in("committee_task_id", ours)
        await svc().from("committee_tasks").delete().in("id", ours)
    }
    await purgeEngine(TYPE)
}

beforeAll(async () => {
    await ensureCastLoaded()
})

runApprovalContract({
    typeKey: TYPE,
    stepKey: "verify", // the contract answers one step; the Evaluator's rating step has its own tests below
    yes: "approved",
    no: "returned",
    asked: "hr",
    notAsked: "outsider",
    cannotRead: "outsider",
    // A Return sends the Group Task back to its members, so HR cannot change it to a Verify; the module says it was
    // already answered. Rating again before HR verifies has its own test below.
    canChange: false,
    silentBells: 0, // the old way tells people from the app, not the database
    setup: async () => {},
    teardown: cleanUp,
    open: async () => (await seed("HR_PENDING", { graded: true })).id,
    twoStep: {
        steps: ["rate", "verify"],
        open: async () => (await seed("AWAITING_EVALUATION")).id,
        answerFirst: async (id) => {
            const { error } = await oldRate("ordinary", id, (await memberRows(id)).map((m) => m.id))
            if (error) throw error
        },
        answerLast: async (id) => {
            const { error } = await oldVerify(id)
            if (error) throw error
        },
    },
    fields: async (id) => {
        const r = await row(id)
        if (r.status === "HR_VERIFIED") return { state: "approved", by: r.hr_verified_by, reason: r.hr_remarks || null }
        if (r.status === "ACTIVE" && r.hr_remarks) {
            const last = (await logs(id)).filter((l) => l.action === "HR_REJECTED").at(-1)
            return { state: "returned", by: last?.actor_id ?? null, reason: r.hr_remarks }
        }
        return { state: "waiting", by: null, reason: null }
    },
    // The Group Task row is gone, so the answer is refused and the Approval stays waiting (nothing observes a delete).
    breakApply: async (id) => {
        await svc().from("committee_task_members").delete().eq("committee_task_id", id)
        await svc().from("committee_task_logs").delete().eq("committee_task_id", id)
        await svc().from("committee_tasks").delete().eq("id", id)
    },
    bells: async (id, who) =>
        (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", "GROUP_TASK_APPROVAL_NEEDED").eq("recipient_id", ids[who])).data,
    oldPath: async (id, who, a, reason = null) => {
        const r = a === "approved" ? await oldVerify(id, who) : await oldReturn(id, who, reason ?? "No")
        return { error: r.error }
    },
    oldFieldWrite: async (id, a) => {
        const r = a === "approved" ? await oldVerify(id, "hr") : await oldReturn(id, "hr", "No")
        if (r.error) throw r.error
    },
})

describe("Group Tasks through the engine", () => {
    beforeAll(async () => {
        await setMode(TYPE, "live")
    })
    afterEach(cleanUp)
    afterAll(async () => {
        await setMode(TYPE, "off")
        await cleanUp()
    })

    it("asks the Evaluator to rate, or the creator when none is named, and nobody else", async () => {
        const named = await seed("AWAITING_EVALUATION")
        expect(await waitingFor("ordinary", named.id)).toBe(true)
        expect(await waitingFor("hr", named.id)).toBe(false) // the creator, but the Evaluator rates
        expect(await waitingFor("outsider", named.id)).toBe(false)
        expect(await waitingFor("support", named.id)).toBe(false)
        const bare = await seed("AWAITING_EVALUATION", { evaluator: null })
        expect(await waitingFor("hr", bare.id)).toBe(true)
        const active = await seed("ACTIVE")
        expect(await waitingFor("ordinary", active.id)).toBe(false)
    })

    it("shows HR the members and ratings it verifies, only while the Group Task waits for them (#1526)", async () => {
        // Made by a head, so HR is not on it and cannot read it (committee_tasks_read has no HR clause).
        const g = await seed("AWAITING_EVALUATION", { createdBy: "head" })
        const ratings = (who) => rpc(who, "approval_group_task_ratings", { p_record: g.id })
        expect((await ratings("hr")).error?.code).toBe("42501") // the Evaluator's step: HR is not asked yet
        const byEvaluator = await ratings("ordinary") // may read it as its Evaluator
        expect(byEvaluator.error).toBeNull()
        expect(byEvaluator.data.members).toHaveLength(2)
        expect((await rate("ordinary", g.id, g.members, 4, "Good")).error).toBeNull()
        const byHr = await ratings("hr")
        expect(byHr.error).toBeNull()
        expect(byHr.data.description).toContain(MARKER)
        expect(byHr.data.members.map((m) => m.grade)).toEqual([4, 4])
        expect(byHr.data.members[0]).toMatchObject({ grade_remarks: "Good" })
        expect((await ratings("outsider")).error?.code).toBe("42501")
        // Once HR has answered, nothing waits for them, and they are back to the table's own rule.
        expect((await answer("hr", g.id, "verify", "approved")).error).toBeNull()
        expect((await ratings("hr")).error?.code).toBe("42501")
    })

    it("tells the Evaluator once when the Group Task goes to them", async () => {
        const g = await seed("AWAITING_EVALUATION")
        const bells = (await svc().from("notifications").select("id").eq("reference_id", g.id).eq("type", "GROUP_TASK_APPROVAL_NEEDED").eq("recipient_id", ids.ordinary)).data
        expect(bells).toHaveLength(1)
    })

    it("rates every member in one answer, the same way as the old function, and sends it to HR", async () => {
        const a = await seed()
        const b = await seed()
        expect((await rate("ordinary", a.id, a.members, 4, "Good")).error).toBeNull()
        expect((await oldRate("ordinary", b.id, b.members, 4)).error).toBeNull()
        expect(await row(a.id)).toMatchObject({ status: "HR_PENDING", hr_remarks: null })
        expect((await row(b.id)).status).toBe("HR_PENDING")
        for (const m of await memberRows(a.id)) expect(m).toMatchObject({ grade: 4, grade_remarks: "Good", rated_by: ids.ordinary })
        for (const m of await memberRows(b.id)) expect(m).toMatchObject({ grade: 4, rated_by: ids.ordinary })
        expect((await logs(a.id)).map((l) => l.action)).toContain("RATED")
        expect((await activity(a.id)).map((e) => e.type)).toContain("APPROVAL")
        // HR is asked next, and the Evaluator no longer is.
        expect(await waitingFor("hr", a.id)).toBe(true)
        expect(await waitingFor("ordinary", a.id)).toBe(false)
        expect(await check(a.id)).toEqual([])
    })

    it("refuses a rating with a member of another Group Task, or none, and saves nothing", async () => {
        const a = await seed()
        const other = await seed()
        const { error } = await rate("ordinary", a.id, [a.members[0], other.members[0]])
        expect(error?.code).toBe("22023")
        const none = await answer("ordinary", a.id, "rate", "approved", null, { ratings: [] })
        expect(none.error?.code).toBe("22023")
        expect((await row(a.id)).status).toBe("AWAITING_EVALUATION")
        expect((await memberRows(a.id)).every((m) => m.grade == null)).toBe(true)
        expect((await rounds(a.id))[0].state).toBe("waiting")
    })

    it("lets only the same people as today rate: the Evaluator, or whoever manages Group Tasks", async () => {
        const g = await seed()
        expect((await rate("outsider", g.id, g.members)).error?.code).toBe("42501")
        expect((await rate("support", g.id, g.members)).error?.code).toBe("42501") // a member cannot rate their own work
        expect((await row(g.id)).status).toBe("AWAITING_EVALUATION")
        expect((await rate("head", g.id, g.members, 3)).error).toBeNull() // a head may manage Group Tasks
        expect((await row(g.id)).status).toBe("HR_PENDING")
    })

    it("lets the Evaluator rate again before HR verifies, and keeps one standing rating", async () => {
        const g = await seed()
        await rate("ordinary", g.id, g.members, 3)
        expect((await rate("ordinary", g.id, g.members, 5, "Better")).error).toBeNull()
        expect((await memberRows(g.id)).every((m) => m.grade === 5)).toBe(true)
        expect((await row(g.id)).status).toBe("HR_PENDING")
        const [round] = await rounds(g.id)
        expect(round).toMatchObject({ state: "waiting", current_step: 2 })
        const held = (await answersOf(round.id)).filter((x) => x.step_key === "rate" && x.cleared_at === null)
        expect(held).toHaveLength(1)
        expect(held[0].answered_by).toBe(ids.ordinary)
    })

    it("lets only HR or a Super Admin verify, the same way as the old path", async () => {
        const a = await seed("HR_PENDING", { graded: true })
        const b = await seed("HR_PENDING", { graded: true })
        for (const who of ["ordinary", "head", "outsider"]) {
            expect((await answer(who, a.id, "verify", "approved")).error?.code, who).toBe("42501")
        }
        expect((await row(a.id)).status).toBe("HR_PENDING")
        expect((await answer("hr", a.id, "verify", "approved", "Checked")).error).toBeNull()
        expect((await oldVerify(b.id, "hr", "Checked")).error).toBeNull()
        const [va, vb] = [await row(a.id), await row(b.id)]
        for (const k of ["status", "hr_verified", "hr_verified_by", "hr_remarks"]) expect(va[k], k).toEqual(vb[k])
        expect(va).toMatchObject({ status: "HR_VERIFIED", hr_verified: true, hr_verified_by: ids.hr })
        expect((await logs(a.id)).map((l) => l.action)).toContain("HR_VERIFIED")
        expect((await activity(a.id)).map((e) => e.type)).toContain("HR_NOTE")
        const c = await seed("HR_PENDING", { graded: true })
        expect((await answer("superAdmin", c.id, "verify", "approved")).error).toBeNull()
        expect((await row(c.id)).hr_verified_by).toBe(ids.superAdmin)
    })

    it("returns it with a reason: back to its members with no grades, and the Evaluator can rate again", async () => {
        const g = await seed("HR_PENDING", { graded: true })
        expect((await answer("hr", g.id, "verify", "returned", " ")).error?.code).toBe("22023")
        expect((await answer("hr", g.id, "verify", "returned", "Recount aisle B")).error).toBeNull()
        expect(await row(g.id)).toMatchObject({ status: "ACTIVE", hr_remarks: "Recount aisle B", hr_verified: false })
        for (const m of await memberRows(g.id)) expect(m).toMatchObject({ status: "PENDING", grade: null, rated_by: null })
        expect((await logs(g.id)).map((l) => l.action)).toContain("HR_REJECTED")
        expect((await rounds(g.id)).map((r) => r.state)).toEqual(["returned"])
        // The members finish again and it goes back to the Evaluator: a new round, the earlier one kept.
        await svc().from("committee_task_members").update({ status: "DONE" }).eq("committee_task_id", g.id)
        await svc().from("committee_tasks").update({ status: "AWAITING_EVALUATION" }).eq("id", g.id)
        expect((await rounds(g.id)).map((r) => [r.round, r.state])).toEqual([[1, "returned"], [2, "waiting"]])
        expect(await waitingFor("ordinary", g.id)).toBe(true)
        expect((await rate("ordinary", g.id, g.members, 4)).error).toBeNull()
        expect(await waitingFor("hr", g.id)).toBe(true)
        expect(await check(g.id)).toEqual([])
    })

    it("follows HR's return made on the old path, and names who returned it", async () => {
        const g = await seed("HR_PENDING", { graded: true })
        expect((await oldReturn(g.id, "hr", "Wrong date")).error).toBeNull()
        const [round] = await rounds(g.id)
        expect(round.state).toBe("returned")
        const held = (await answersOf(round.id)).filter((x) => x.step_key === "verify" && x.cleared_at === null)
        expect(held).toHaveLength(1)
        expect(held[0]).toMatchObject({ answer: "returned", answered_by: ids.hr, reason: "Wrong date" })
        expect(await check(g.id)).toEqual([])
    })

    it("answers once: a verified Group Task is not verified or returned again, and nothing is taken back", async () => {
        const g = await seed("HR_PENDING", { graded: true })
        await answer("hr", g.id, "verify", "approved")
        expect((await answer("hr", g.id, "verify", "approved")).error?.message).toMatch(/already answered/)
        expect((await answer("hr", g.id, "verify", "returned", "Too late")).error?.message).toMatch(/already answered/)
        expect((await rate("ordinary", g.id, g.members)).error).not.toBeNull()
        const back = await rpc("hr", "approval_take_back", { p_type: TYPE, p_record: g.id, p_step: "verify", p_reason: "Mistake" })
        expect(back.error).not.toBeNull()
        expect((await row(g.id)).status).toBe("HR_VERIFIED")
    })

    it("reopens from hold as a new round, with the earlier answers kept", async () => {
        const g = await seed("HR_PENDING", { graded: true })
        const before = await rounds(g.id)
        expect(before).toHaveLength(1)
        const kept = (await answersOf(before[0].id)).length
        await svc().from("committee_tasks").update({ status: "ON_HOLD", held_prev_status: "HR_PENDING", held_at: new Date().toISOString() }).eq("id", g.id)
        expect((await rounds(g.id)).map((r) => r.state)).toEqual(["cancelled"])
        expect(await waitingFor("hr", g.id)).toBe(false)
        // Reopened: back to the status it held before.
        await svc().from("committee_tasks").update({ status: "HR_PENDING", held_prev_status: null, held_at: null }).eq("id", g.id)
        const after = await rounds(g.id)
        expect(after.map((r) => [r.round, r.state])).toEqual([[1, "cancelled"], [2, "waiting"]])
        expect((await answersOf(after[0].id)).length).toBe(kept)
        expect(after[1].current_step).toBe(2)
        expect(await waitingFor("hr", g.id)).toBe(true)
        expect(await check(g.id)).toEqual([])
    })

    it("stops waiting for the Evaluator when a member takes their part back", async () => {
        const g = await seed()
        expect(await waitingFor("ordinary", g.id)).toBe(true)
        await svc().from("committee_tasks").update({ status: "ACTIVE", awaiting_evaluation_at: null }).eq("id", g.id)
        expect((await rounds(g.id)).map((r) => r.state)).toEqual(["cancelled"])
        expect(await waitingFor("ordinary", g.id)).toBe(false)
        expect(await check(g.id)).toEqual([])
    })
})
