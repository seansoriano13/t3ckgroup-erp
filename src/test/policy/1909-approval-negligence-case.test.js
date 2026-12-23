/**
 * Deciding a Negligence Case: the Approval type negligence_case (#1909, ADR 0057). The shared contract suite,
 * then its own rules: when it can be decided, who decides, when both Final Approvers are needed, and what
 * #1910 reads. 20270130200000_1909_negligence_case.sql
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { runApprovalContract } from "./support/approvalContract.js"
import { TYPE, day, negligenceFixture, rpc } from "./support/negligence.js"

const svc = () => serviceClient()
let fx

beforeAll(async () => {
    await ensureCastLoaded()
    fx = await negligenceFixture(await useCommissionSetup())
})
afterAll(() => fx.teardown())

runApprovalContract({
    typeKey: TYPE,
    stepKey: "decide",
    yes: "approved",
    no: "declined",
    yesReason: "Both sides read.",
    asked: "ipasSigner",
    // Reads every case, and decides none.
    notAsked: "superAdmin",
    cannotRead: "stageParticipant",
    canChange: false,
    setup: async () => {},
    teardown: async () => {},
    open: () => fx.waiting(),
    fields: async (id) => {
        const r = await fx.row(id)
        return { state: { deciding: "waiting", decided: "approved", dismissed: "declined" }[r.status], by: r.first_by, reason: r.first_reason }
    },
    // The operator took the case further: the answer no longer fits it.
    breakApply: async (id) => {
        await sql().query("begin; set local approval.engine = 'on'; update public.commission_negligence_cases set status = 'confirming' where id = '" + id + "'; commit")
    },
    bells: async (id, who) => (await fx.notices(id, "NEGLIGENCE_CASE_NEEDED")).filter((n) => n.recipient_id === ids[who]),
    oldPath: async (id, who) => (await clientFor(who)).from("commission_negligence_cases").update({ status: "decided" }).eq("id", id).select(),
    oldPathRefused: true,
    oldFieldWrite: (id, a) =>
        ok(svc().from("commission_negligence_cases").update({
            status: a === "approved" ? "decided" : "dismissed", first_level: a === "approved" ? "minor" : null,
            first_by: ids.ipasSigner, first_at: new Date().toISOString(), first_reason: "Repair",
        }).eq("id", id), "repair"),
})

describe("deciding a Negligence Case", () => {
    beforeEach(async () => {
        await fx.clear()
        await setFinalApprovers("ipasSigner", "warehouse")
    })
    const read = (who, id) => rpc(who, "approval_for_record", { p_type: TYPE, p_record: id }).then((r) => r.data)
    const waits = async (who, id) => (await rpc(who, "approval_waiting_for_me", { p_type: TYPE })).data.some((r) => r.record_id === id)
    const level = (l) => ({ p_detail: { level: l } })

    it("waits for the answer, or for the day after the last day", async () => {
        const id = await fx.filed()
        expect((await fx.decide("ipasSigner", id)).error?.message).toMatch(/can answer until/)
        expect(await read("ipasSigner", id)).toBeNull()
        await fx.agedBy(id, 5)
        expect((await fx.decide("ipasSigner", id)).error?.message).toMatch(/can answer until/)
        await fx.agedBy(id, 6)
        // Before the morning's job has run.
        expect((await fx.decide("ipasSigner", id)).error).toBeNull()
        expect((await fx.row(id)).status).toBe("decided")

        const answered = await fx.filed()
        await ok(fx.answer("technical", answered), "answer")
        expect(await waits("ipasSigner", answered)).toBe(true)
        expect((await fx.decide("ipasSigner", answered)).error).toBeNull()
    })

    it("goes on when someone opens it after the last day", async () => {
        const id = await fx.filed()
        await fx.agedBy(id, 6)
        expect(await waits("ipasSigner", id)).toBe(false)
        expect((await fx.view("ipasSigner", id)).data).toMatchObject({ status: "deciding", canDecide: true, asked: { id: ids.ipasSigner } })
        expect(await waits("ipasSigner", id)).toBe(true)
    })

    it("agrees, changes the level or dismisses, each with a reason", async () => {
        const same = await fx.waiting()
        expect((await fx.decide("ipasSigner", same, "approved", null)).error?.message).toMatch(/Say why/)
        expect((await fx.decide("ipasSigner", same, "approved", "x", level("huge"))).error?.message).toMatch(/Pick a level/)
        await ok(fx.decide("ipasSigner", same), "agree")
        expect(await fx.row(same)).toMatchObject({ status: "decided", first_level: "moderate", second_by: null })

        const lower = await fx.waiting({ level: "critical" })
        await ok(fx.decide("ipasSigner", lower, "approved", "A small part of it.", level("minor")), "lower")
        expect(await fx.row(lower)).toMatchObject({ status: "decided", level_filed: "critical", first_level: "minor" })

        const none = await fx.waiting()
        await ok(fx.decide("ipasSigner", none, "declined", "The supplier's fault."), "dismiss")
        expect(await fx.row(none)).toMatchObject({ status: "dismissed", first_level: null })
        // It stays on record for its readers, marked dismissed.
        expect((await fx.view("technical", none)).data).toMatchObject({ status: "dismissed", decision: { level: null, reason: "The supplier's fault." } })
        expect((await fx.list("hr")).cases.find((c) => c.id === none).status).toBe("dismissed")
        expect((await fx.notices(none, "NEGLIGENCE_CASE_DECIDED")).map((n) => n.recipient_id).sort()).toEqual([ids.hr, ids.technical].sort())
    })

    it("needs the second Final Approver for Critical, also when it is raised to it", async () => {
        for (const [filedAs, extra] of [["critical", {}], ["minor", level("critical")]]) {
            const id = await fx.waiting({ level: filedAs })
            await ok(fx.decide("ipasSigner", id, "approved", "Serious.", extra), "first")
            expect((await fx.row(id)).status, filedAs).toBe("confirming")
            expect(await fx.decided("operations", "technical"), filedAs).toEqual([])
            expect(await fx.notices(id, "NEGLIGENCE_CASE_DECIDED"), filedAs).toEqual([])
            // The second has a share in this department too, but the case is not about them.
            expect(await waits("warehouse", id), filedAs).toBe(true)
            expect((await fx.notices(id, "NEGLIGENCE_CASE_NEEDED")).map((n) => n.recipient_id).sort(), filedAs).toEqual([ids.ipasSigner, ids.warehouse].sort())
            for (const who of ["ipasSigner", "superAdmin"]) expect((await fx.second(who, id)).error?.code, who).toBe("42501")
            await ok(fx.second("warehouse", id), "second")
            expect(await fx.row(id)).toMatchObject({ status: "decided", first_level: "critical", second_by: ids.warehouse })
            expect((await read("hr", id)).state).toBe("approved")
            await fx.clear()
        }
    })

    it("goes back to the first with the reason when the second disagrees", async () => {
        const id = await fx.waiting({ level: "critical" })
        await ok(fx.decide("ipasSigner", id, "approved", "Serious."), "first")
        expect((await fx.second("warehouse", id, "returned", " ")).error?.message).toMatch(/needs a reason/)
        expect((await fx.second("warehouse", id, "declined", "No.")).error).toBeTruthy()
        await ok(fx.second("warehouse", id, "returned", "Too harsh."), "back")
        expect(await fx.row(id)).toMatchObject({ status: "deciding", first_by: null, first_level: null })
        expect(await waits("warehouse", id)).toBe(false)
        expect(await waits("ipasSigner", id)).toBe(true)
        const { data } = await fx.view("ipasSigner", id)
        expect(data.history.at(-1)).toMatchObject({ action: "sent_back", reason: "Too harsh.", by: { id: ids.warehouse } })
        // Lowered now, so one person is enough and the second step is gone.
        await ok(fx.decide("ipasSigner", id, "approved", "Agreed, lower.", level("major")), "again")
        expect((await fx.row(id)).status).toBe("decided")
        expect((await read("hr", id)).steps.map((s) => s.key)).toEqual(["decide"])
    })

    it("needs both for a case on a whole department, whatever the outcome", async () => {
        for (const [answer, end, engine] of [["approved", "decided", "approved"], ["declined", "dismissed", "declined"]]) {
            const id = await fx.waiting({ department: "sales", about: null, level: "minor" })
            await ok(fx.decide("ipasSigner", id, answer, "Nobody alone."), "first")
            expect((await fx.row(id)).status).toBe("confirming")
            await ok(fx.second("warehouse", id), "second")
            expect((await fx.row(id)).status).toBe(end)
            expect((await read("hr", id)).state).toBe(engine)
        }
        expect((await fx.decided("sales", "support")).map((c) => c.level)).toEqual(["minor"])
    })

    it("lets nobody decide a case about themselves: the other Final Approver does, alone", async () => {
        // The second, named on a Critical case.
        const onSecond = await fx.waiting({ about: "warehouse", level: "critical" })
        expect((await fx.decide("warehouse", onSecond)).error?.message).toMatch(/not asked to decide a case about you/)
        await ok(fx.decide("ipasSigner", onSecond), "first alone")
        expect((await fx.row(onSecond)).status).toBe("decided")

        // The first, named on one.
        await setFinalApprovers("technical", "ipasSigner")
        const onFirst = await fx.waiting({ about: "technical", level: "critical" })
        expect((await fx.decide("technical", onFirst)).error?.message).toMatch(/not asked to decide a case about you/)
        expect(await waits("technical", onFirst)).toBe(false)
        expect((await fx.notices(onFirst, "NEGLIGENCE_CASE_NEEDED")).map((n) => n.recipient_id)).toEqual([ids.ipasSigner])
        await ok(fx.decide("ipasSigner", onFirst), "second alone")
        expect((await fx.row(onFirst)).status).toBe("decided")

        // With a share in the department the case is on.
        const onDepartment = await fx.waiting({ about: null })
        expect((await fx.decide("technical", onDepartment)).error?.code).toBe("42501")
        await ok(fx.decide("ipasSigner", onDepartment), "the other alone")
        expect((await fx.row(onDepartment)).status).toBe("decided")

        await setFinalApprovers("technical", "warehouse")
        expect((await fx.file({ about: null })).error?.message).toMatch(/nobody could decide/)
    })

    it("shows who filed it in the queue, and who it is about in the title only", async () => {
        const id = await fx.waiting({ by: "logistics" })
        const whole = await fx.waiting({ department: "sales", about: null })
        const { data } = await rpc("ipasSigner", "approval_waiting_for_me", { p_type: TYPE })
        expect(data.find((r) => r.record_id === id)).toMatchObject({ title: "Case about TCA Technical", person_id: ids.logistics })
        expect(data.find((r) => r.record_id === whole)).toMatchObject({ title: "Case about everyone in Sales", person_id: ids.hr })
        const [notice] = await fx.notices(id, "NEGLIGENCE_CASE_NEEDED")
        expect(`${notice.title} ${notice.message}`).not.toMatch(/technical|moderate/i)
    })

    it("has no stand-in: not a Super Admin, and a missing approver is named", async () => {
        const id = await fx.waiting({ level: "critical" })
        for (const who of ["superAdmin", "checkByTwo", "hr", "warehouse", "logistics", "technical"]) {
            expect((await fx.decide(who, id)).error, who).toBeTruthy()
        }
        await setFinalApprovers("ipasSigner")
        expect((await fx.decide("ipasSigner", id)).error?.message).toMatch(/set the second one in Settings > Approvers/)
        await setFinalApprovers(null, "warehouse")
        expect((await fx.decide("warehouse", id)).error?.message).toMatch(/Settings > Approvers/)
        expect((await fx.view("hr", id)).data).toMatchObject({ status: "deciding", asked: null })
        expect((await fx.row(id)).status).toBe("deciding")
        expect((await fx.decide("stageParticipant", id)).error?.code).toBe("P0002")
    })

    it("gives #1910 the decided cases of one person in one department on one SOR", async () => {
        const id = await fx.waiting({ happenedOn: day(-20) })
        expect(await fx.decided("operations", "technical")).toEqual([])
        await ok(fx.decide("ipasSigner", id, "approved", "Read both.", level("major")), "decide")
        const dismissed = await fx.waiting()
        await ok(fx.decide("ipasSigner", dismissed, "declined"), "dismiss")
        expect(await fx.decided("operations", "technical")).toMatchObject([{ case_id: id, level: "major", reason: "Read both." }])
        expect((await sql().query("select happened_on::text as d from public._commission_negligence_decided($1, $2, $3)", [fx.sor, fx.departments.operations, ids.technical])).rows).toEqual([{ d: day(-20) }])
        for (const [department, about] of [["operations", "stageParticipant"], ["sales", "technical"]]) expect(await fx.decided(department, about)).toEqual([])
    })
})
