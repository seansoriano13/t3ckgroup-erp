/**
 * Task grades and HR verification through the approval engine (#1521, spec #1508, ADR 0057): the shared
 * contract suite for the type, plus the checks only tasks have. The same answer leaves the same task row as
 * the old path (a direct write by the head or HR, as the Tasks service does it).
 * 20270102111000_1521_approval_task.sql
 *
 * NOTE: written without a local database; the first run is the PR check. Cast: ordinary (SALES / NGO) logs the
 * task; subHead (NGO) and head (SALES, no sub-department) are the heads asked; hr verifies; outsider is nobody.
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"
import { MARKER, makeTask } from "./support/rows.js"

const TYPE = "task"
const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const created = []

const seed = async (status = "AWAITING APPROVAL", { loggedBy = "ordinary", reportedTo = null } = {}) => {
    const id = await makeTask({ loggedBy: ids[loggedBy], reportedTo: reportedTo ? ids[reportedTo] : null })
    const { error } = await svc().from("tasks").update({ status }).eq("id", id)
    if (error) throw new Error(error.message)
    created.push(id)
    return id
}
// A task the head already graded, waiting for HR (the step the shared contract answers).
const seedGraded = async () => {
    const { data, error } = await svc().from("tasks").insert({
        logged_by: ids.ordinary, task_description: `${MARKER} Prepare the quotation pack`, project_title: `${MARKER} Internal`,
        status: "COMPLETED", grade: 3, remarks: "", evaluated_by: ids.subHead, evaluated_at: new Date().toISOString(), hr_verified: false,
    }).select("id").single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    return data.id
}
const row = async (id) => (await svc().from("tasks").select("*").eq("id", id).single()).data
const log = async (id) => (await svc().from("task_activity").select("*").eq("task_id", id).order("created_at")).data ?? []
const rounds = async (id) => (await svc().from("approvals").select("*").eq("type_key", TYPE).eq("record_id", id).order("round")).data ?? []
const answer = (who, id, step, a, reason = null, detail = {}) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: step, p_answer: a, p_reason: reason, p_detail: detail })
const grade = (who, id, g = 4, reason = null) => answer(who, id, "grade", "approved", reason, { grade: g })
const waitingFor = async (who, id) =>
    ((await rpc(who, "approval_waiting_for_me", { p_type: TYPE })).data ?? []).some((r) => r.record_id === id)

// What the old path writes (the Tasks service): the head's grade, then HR's verification, as direct updates
// made by that person (the verification guard reads the signed-in person, so the service role cannot write it).
const asWho = async (who) => clientFor(who)
const oldGrade = async (id, who, g, remarks = "") =>
    (await asWho(who)).from("tasks").update({
        status: "COMPLETED", grade: g, remarks, end_at: new Date().toISOString(), evaluated_by: ids[who],
        evaluated_at: new Date().toISOString(), hr_verified: false, hr_verified_at: null, edited_by: ids[who], edited_at: new Date().toISOString(),
    }).eq("id", id)
const oldVerify = async (id, who, notes = "") =>
    (await asWho(who)).from("tasks").update({ hr_verified: true, hr_verified_at: new Date().toISOString(), hr_remarks: notes, edited_by: ids[who], edited_at: new Date().toISOString() }).eq("id", id)
const oldReturn = async (id, who, reason) =>
    (await asWho(who)).from("tasks").update({ status: "NOT APPROVED", hr_verified: false, hr_remarks: reason, edited_by: ids[who], edited_at: new Date().toISOString() }).eq("id", id)

const cleanUp = async () => {
    const ours = created.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await svc().from("task_activity").delete().in("task_id", ours)
        await svc().from("tasks").delete().in("id", ours)
    }
    await purgeEngine(TYPE)
}

beforeAll(async () => {
    await ensureCastLoaded()
})

runApprovalContract({
    typeKey: TYPE,
    stepKey: "verify", // the contract answers one step; the head's grade step has its own tests below
    yes: "approved",
    no: "returned",
    asked: "hr",
    notAsked: "outsider",
    cannotRead: "outsider",
    // A Return sends the task back to the employee, so HR cannot change it to a Verify; the module says it was
    // already answered. Undoing a verification, and changing a grade, have their own tests below.
    canChange: false,
    silentBells: 0, // the old way tells people from the app, not the database
    setup: async () => {},
    teardown: cleanUp,
    open: () => seedGraded(),
    twoStep: {
        steps: ["grade", "verify"],
        open: () => seed(),
        answerFirst: async (id) => {
            const { error } = await oldGrade(id, "subHead", 3)
            if (error) throw error
        },
        answerLast: async (id) => {
            const { error } = await oldVerify(id, "hr")
            if (error) throw error
        },
    },
    fields: async (id) => {
        const r = await row(id)
        const state = r.status === "NOT APPROVED" ? "returned" : r.hr_verified ? "approved" : "waiting"
        return { state, by: r.edited_by, reason: r.hr_remarks || null }
    },
    // The task row is gone, so the answer is refused and the Approval stays waiting (nothing observes a delete).
    breakApply: (id) => svc().from("tasks").delete().eq("id", id),
    bells: async (id, who) =>
        (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", "TASK_APPROVAL_NEEDED").eq("recipient_id", ids[who])).data,
    oldPath: async (id, who, a, reason = null) => {
        const r = a === "approved" ? await oldVerify(id, who) : await oldReturn(id, who, reason ?? "No")
        return { error: r.error }
    },
    oldFieldWrite: async (id, a) => {
        const r = a === "approved" ? await oldVerify(id, "hr") : await oldReturn(id, "hr", "No")
        if (r.error) throw r.error
    },
})

describe("Tasks through the engine", () => {
    beforeAll(async () => {
        await setMode(TYPE, "live")
    })
    afterEach(cleanUp)
    afterAll(async () => {
        await setMode(TYPE, "off")
        await cleanUp()
    })

    it("asks the same heads as today: the person reported to, else the author's sub-department head and department head", async () => {
        const named = await seed("AWAITING APPROVAL", { reportedTo: "subHead" })
        expect(await waitingFor("subHead", named)).toBe(true)
        expect(await waitingFor("head", named)).toBe(false)
        const open = await seed()
        expect(await waitingFor("subHead", open)).toBe(true)
        expect(await waitingFor("head", open)).toBe(true)
        expect(await waitingFor("outsider", open)).toBe(false)
        expect(await waitingFor("ordinary", open)).toBe(false)
        expect(await waitingFor("hr", open)).toBe(false)
    })

    it("grades the same columns as the old way, then HR verifies the same way", async () => {
        const a = await seed()
        const b = await seed()
        expect((await grade("subHead", a, 4, "Good work")).error).toBeNull()
        expect((await oldGrade(b, "subHead", 4, "Good work")).error).toBeNull()
        const keys = ["status", "grade", "remarks", "evaluated_by", "hr_verified", "hr_verified_at", "edited_by"]
        const [ra, rb] = [await row(a), await row(b)]
        for (const k of keys) expect(ra[k], k).toEqual(rb[k])
        expect(ra.evaluated_at).not.toBeNull()
        expect(await waitingFor("hr", a)).toBe(true)
        expect(await waitingFor("subHead", a)).toBe(false)

        expect((await answer("hr", a, "verify", "approved", "Checked")).error).toBeNull()
        expect((await oldVerify(b, "hr", "Checked")).error).toBeNull()
        const [va, vb] = [await row(a), await row(b)]
        for (const k of ["status", "grade", "hr_verified", "hr_remarks", "edited_by"]) expect(va[k], k).toEqual(vb[k])
        expect(va.hr_verified).toBe(true)
        expect((await log(a)).map((e) => e.type)).toEqual(expect.arrayContaining(["APPROVAL", "HR_NOTE"]))
    })

    it("refuses a grade outside 1 to 5, or none, and saves nothing", async () => {
        const id = await seed()
        for (const g of [0, 6, null]) {
            const { error } = await answer("subHead", id, "grade", "approved", null, g === null ? {} : { grade: g })
            expect(error?.code).toBe("22023")
        }
        expect((await row(id)).status).toBe("AWAITING APPROVAL")
    })

    it("returns from the grade step with a reason (grade 0), and from HR with the head's grade kept", async () => {
        const a = await seed()
        const { error: noReason } = await answer("subHead", a, "grade", "returned", " ")
        expect(noReason?.code).toBe("22023")
        expect((await answer("subHead", a, "grade", "returned", "Add detail")).error).toBeNull()
        expect(await row(a)).toMatchObject({ status: "NOT APPROVED", grade: 0, remarks: "Add detail", evaluated_by: ids.subHead })

        const b = await seed()
        await grade("subHead", b, 5)
        expect((await answer("hr", b, "verify", "returned", "Wrong date")).error).toBeNull()
        expect(await row(b)).toMatchObject({ status: "NOT APPROVED", grade: 5, hr_remarks: "Wrong date", hr_verified: false })
    })

    it("opens a new round when a returned task is sent again, and keeps the earlier round", async () => {
        const id = await seed()
        await answer("subHead", id, "grade", "returned", "Add detail")
        expect((await rounds(id)).map((r) => r.state)).toEqual(["returned"])
        await svc().from("tasks").update({ status: "AWAITING APPROVAL" }).eq("id", id)
        const after = await rounds(id)
        expect(after.map((r) => [r.round, r.state])).toEqual([[1, "returned"], [2, "waiting"]])
        expect(await waitingFor("subHead", id)).toBe(true)
    })

    it("never lets the person who logged the task answer it, and keeps outsiders out", async () => {
        const id = await seed()
        expect((await grade("ordinary", id)).error?.code).toBe("42501")
        expect((await grade("outsider", id)).error?.code).toBe("42501")
        expect((await answer("hr", id, "verify", "approved")).error).not.toBeNull()
        expect((await row(id)).status).toBe("AWAITING APPROVAL")
    })

    it("lets a Super Admin answer either step", async () => {
        const id = await seed()
        expect((await grade("superAdmin", id, 3)).error).toBeNull()
        expect((await answer("superAdmin", id, "verify", "approved")).error).toBeNull()
        expect((await row(id)).hr_verified).toBe(true)
    })

    it("lets the head change the grade while the task waits for HR, and refuses it once HR verified", async () => {
        const id = await seed()
        await grade("subHead", id, 3)
        expect((await grade("subHead", id, 5, "Better than I thought")).error).toBeNull()
        expect(await row(id)).toMatchObject({ status: "COMPLETED", grade: 5, hr_verified: false })
        expect(await waitingFor("hr", id)).toBe(true)
        await answer("hr", id, "verify", "approved")
        const { error } = await grade("subHead", id, 2)
        expect(error).not.toBeNull()
        expect((await row(id)).grade).toBe(5)
    })

    it("takes a grade back to awaiting approval, and refuses it after HR verified", async () => {
        const id = await seed()
        await grade("subHead", id, 3)
        const back = await rpc("subHead", "approval_take_back", { p_type: TYPE, p_record: id, p_step: "grade", p_reason: "Wrong task" })
        expect(back.error).toBeNull()
        expect(await row(id)).toMatchObject({ status: "AWAITING APPROVAL", grade: 0, evaluated_by: null })
        expect(await waitingFor("subHead", id)).toBe(true)

        await grade("subHead", id, 3)
        await answer("hr", id, "verify", "approved")
        const refused = await rpc("subHead", "approval_take_back", { p_type: TYPE, p_record: id, p_step: "grade", p_reason: "Too late" })
        expect(refused.error).not.toBeNull()
        expect((await row(id)).hr_verified).toBe(true)
    })

    it("undoes an HR verification", async () => {
        const id = await seed()
        await grade("subHead", id, 3)
        await answer("hr", id, "verify", "approved")
        const back = await rpc("hr", "approval_take_back", { p_type: TYPE, p_record: id, p_step: "verify", p_reason: "Verified by mistake" })
        expect(back.error).toBeNull()
        expect(await row(id)).toMatchObject({ status: "COMPLETED", hr_verified: false, grade: 3 })
    })

    it("answers a batch one task at a time: a refused task does not stop the others, and the result says which", async () => {
        const a = await seed()
        const b = await seed()
        const c = await seed("COMPLETED") // not waiting at the grade step
        const { data, error } = await rpc("subHead", "approval_answer_many", {
            p_type: TYPE,
            p_items: [a, c, b].map((id) => ({ record: id, step: "grade", answer: "approved", reason: "Bulk approved", detail: { grade: 3 } })),
        })
        expect(error).toBeNull()
        const by = Object.fromEntries(data.map((r) => [r.record, r]))
        expect(by[a].ok).toBe(true)
        expect(by[b].ok).toBe(true)
        expect(by[c].ok).toBe(false)
        expect(await row(a)).toMatchObject({ status: "COMPLETED", grade: 3 })
        expect(await row(b)).toMatchObject({ status: "COMPLETED", grade: 3 })
    })

    it("undoes a batch, and keeps going past a task that cannot be undone", async () => {
        const a = await seed()
        const b = await seed()
        await grade("subHead", a, 3)
        await grade("subHead", b, 3)
        await answer("hr", b, "verify", "approved")
        const { data, error } = await rpc("subHead", "approval_take_back_many", {
            p_type: TYPE,
            p_items: [a, b].map((id) => ({ record: id, step: "grade", reason: "Undo bulk" })),
        })
        expect(error).toBeNull()
        expect(data.find((r) => r.record === a).ok).toBe(true)
        expect(data.find((r) => r.record === b).ok).toBe(false)
        expect((await row(a)).status).toBe("AWAITING APPROVAL")
    })
})
