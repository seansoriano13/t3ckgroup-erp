/**
 * The shared contract suite for the approval engine (#1509, spec #1508, ADR 0057).
 *
 * Every Approval type runs the same checks; a new type only adds its own fixture. Since #1529 the engine is the
 * only way to answer: a module's old decision function and a direct write to its fields are refused by the
 * database. See "Adding an Approval type to the contract" in docs/testing.md and docs/approvals/adding-a-type.md.
 *
 * A fixture says how to open a record of the type and how to read the module's own fields:
 *
 *   typeKey        approval_types.key
 *   stepKey        the first step's key
 *   yes, no        the answers the first step allows (no needs a reason): "approved", "declined"
 *   asked          cast key of someone the first step asks
 *   notAsked       cast key of someone it does not ask
 *   cannotRead     cast key of someone who cannot read the record
 *   open()         makes a record that waits for approval, returns its id (cleans up after itself)
 *   fields(id)     the module's own approval fields: { state, by, reason }
 *   breakApply(id) makes the module refuse the next answer (Apply raises), without touching the engine
 *   bells(id, who) the "needs your approval" notices the cast key `who` holds for the record
 *   setup()/teardown()  once per file (who is asked, and so on)
 *   oldPath(id, who, answer, reason)  answers through the module's own function, as an old copy of the app does
 *   oldPathRoutes  true when that function is the module's button and answers through the engine (ipas_sign,
 *                  transmittal_check, ...); false when it is an old decision function the database now refuses
 *   oldFieldWrite(id, answer)         writes the module's fields directly; the database refuses it
 *   yesDetail      optional: the detail sent with every yes (a task's grade)
 *   yesReason      optional: the reason sent with every yes that is given none (a Go needs one)
 *   canChange      whether an answer can change or be taken back
 *   no             null for a type whose step only allows a yes (the no checks are skipped)
 *   openBell       false for a type whose Approval opens without telling anyone (IPAS Delivery opens when the IPAS is raised and
 *                  is listed once the sign-off can be given), which skips the "tells the people asked once" check
 *
 * The checks count only the answers of stepKey, so a record that opens with an earlier step already answered (a task
 * the head graded, waiting for HR) is read the same as a one-step record.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./cast.js"
import { serviceClient } from "./stack.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

/** The database's refusal of an answer given outside the engine (#1529). */
export const OLD_PATH_REFUSED = /Answers are given in Approvals/

/** The error a call gave, whether it returned one ({ error }) or threw it; null when it worked. */
export const errorOf = async (fn) => {
    try {
        return (await fn())?.error ?? null
    } catch (e) {
        return e
    }
}

/** Teardown: the engine's rows for a type (they point at employees, which the cast teardown deletes). */
export const purgeEngine = async (typeKey) => {
    await svc().from("approval_errors").delete().eq("type_key", typeKey)
    const { data } = await svc().from("approvals").select("id").eq("type_key", typeKey)
    const idsOf = (data ?? []).map((a) => a.id)
    if (!idsOf.length) return
    await svc().from("approval_answers").delete().in("approval_id", idsOf)
    await svc().from("approvals").delete().in("id", idsOf)
}

export function runApprovalContract(fx) {
    const answer = (who, id, a, reason = null, extra = {}) =>
        rpc(who, "approval_answer", { p_type: fx.typeKey, p_record: id, p_step: fx.stepKey, p_answer: a, p_reason: reason ?? (a === fx.yes ? (fx.yesReason ?? null) : null), ...(a === fx.yes && fx.yesDetail ? { p_detail: fx.yesDetail } : {}), ...extra })
    const forRecord = async (who, id) => (await rpc(who, "approval_for_record", { p_type: fx.typeKey, p_record: id })).data
    // The answers of the step under test only, unless allSteps (the two-step catch-up check).
    const engineRows = async (id, { allSteps = false } = {}) => {
        const { data: approvals } = await svc().from("approvals").select("*").eq("type_key", fx.typeKey).eq("record_id", id)
        const ap = approvals ?? []
        const { data: answers } = ap.length
            ? await svc().from("approval_answers").select("*").in("approval_id", ap.map((a) => a.id)).order("answered_at")
            : { data: [] }
        return { approvals: ap, answers: (answers ?? []).filter((a) => allSteps || a.step_key === fx.stepKey) }
    }
    const waitingFor = async (who, id) =>
        ((await rpc(who, "approval_waiting_for_me", { p_type: fx.typeKey })).data ?? []).some((r) => r.record_id === id)

    describe(`Approval contract: ${fx.typeKey}`, () => {
        beforeAll(async () => {
            await ensureCastLoaded()
            await fx.setup()
        })
        afterAll(async () => {
            await fx.teardown()
            await purgeEngine(fx.typeKey)
        })

        it("asks the right people, and not the others", async () => {
            const id = await fx.open()
            expect(await waitingFor(fx.asked, id)).toBe(true)
            expect(await waitingFor(fx.notAsked, id)).toBe(false)
            const { data: count } = await rpc(fx.asked, "approval_waiting_count", { p_type: fx.typeKey })
            expect(count).toBeGreaterThanOrEqual(1)
            const view = await forRecord(fx.asked, id)
            expect(view.state).toBe("waiting")
            expect(view.can_answer).toBe(true)
        })

        it.skipIf(fx.openBell === false)("tells the people asked once when a record opens, and not the opener", async () => {
            const id = await fx.open()
            expect(await fx.bells(id, fx.asked)).toHaveLength(1)
        })

        it("refuses a wrong person with a clear message, and saves nothing", async () => {
            const id = await fx.open()
            const { error } = await answer(fx.notAsked, id, fx.yes)
            expect(error?.code).toBe("42501")
            expect(error.message).toMatch(/not asked/)
            expect((await fx.fields(id)).state).toBe("waiting")
            expect((await engineRows(id)).answers.filter((a) => a.answered_by && a.detail?.filled_in !== true)).toHaveLength(0)
        })

        it.skipIf(!fx.no)("refuses a no without a reason", async () => {
            const id = await fx.open()
            for (const reason of [null, "   "]) {
                const { error } = await answer(fx.asked, id, fx.no, reason)
                expect(error?.code).toBe("22023")
                expect(error.message).toMatch(/needs a reason/)
            }
            expect((await fx.fields(id)).state).toBe("waiting")
        })

        it("saves a yes: the module's fields are filled and the answer is recorded", async () => {
            const id = await fx.open()
            const { error } = await answer(fx.asked, id, fx.yes)
            expect(error).toBeNull()
            const f = await fx.fields(id)
            expect(f.state).toBe(fx.yes)
            expect(f.by).toBe(ids[fx.asked])
            const { approvals, answers } = await engineRows(id)
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe(fx.yes)
            const mine = answers.filter((a) => a.cleared_at === null)
            expect(mine).toHaveLength(1)
            expect(mine[0].answered_by).toBe(ids[fx.asked])
            expect(await waitingFor(fx.asked, id)).toBe(false)
        })

        it.skipIf(!fx.no)("saves a no with its reason, and tells the others", async () => {
            const id = await fx.open()
            expect((await answer(fx.asked, id, fx.no, "Not now")).error).toBeNull()
            const f = await fx.fields(id)
            expect(f.state).toBe(fx.no)
            expect(f.reason).toBe("Not now")
            const { answers } = await engineRows(id)
            expect(answers.at(-1).reason).toBe("Not now")
        })

        it("refuses by the module save no answer, no history and no notification", async () => {
            const id = await fx.open()
            const before = await engineRows(id)
            await fx.breakApply(id)
            const { error } = await answer(fx.asked, id, fx.yes)
            expect(error).not.toBeNull()
            const after = await engineRows(id)
            expect(after.answers).toHaveLength(before.answers.length)
            expect(after.approvals[0].state).toBe("waiting")
            const { data: bells } = await svc().from("notifications").select("id").eq("reference_id", id).like("type", "%_ANSWERED")
            expect(bells ?? []).toHaveLength(0)
        })

        it("gives one result when two answer at the same moment", async () => {
            const id = await fx.open()
            const both = await Promise.all([
                answer(fx.asked, id, fx.yes, null, { p_seen_state: "waiting" }),
                fx.no
                    ? answer(fx.asked, id, fx.no, "Too dear", { p_seen_state: "waiting" })
                    : answer(fx.asked, id, fx.yes, null, { p_seen_state: "waiting" }),
            ])
            const failed = both.filter((r) => r.error)
            expect(failed).toHaveLength(1)
            expect(failed[0].error.message).toMatch(/already answered/)
            const { answers } = await engineRows(id)
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(1)
        })

        it("lets an answer change or be taken back where the type allows it", async () => {
            const id = await fx.open()
            if (!fx.no) {
                expect((await answer(fx.asked, id, fx.yes)).error).toBeNull()
                if (!fx.canChange) expect((await answer(fx.asked, id, fx.yes)).error?.message).toMatch(/already answered/)
                return
            }
            await answer(fx.asked, id, fx.no, "Not now")
            if (!fx.canChange) {
                expect((await answer(fx.asked, id, fx.yes)).error?.message).toMatch(/already answered/)
                return
            }
            expect((await answer(fx.asked, id, fx.yes)).error).toBeNull()
            expect((await fx.fields(id)).state).toBe(fx.yes)
            let { answers } = await engineRows(id)
            expect(answers).toHaveLength(2)
            expect(answers.filter((a) => a.cleared_at !== null)).toHaveLength(1) // kept, marked cleared
            expect((await rpc(fx.asked, "approval_take_back", { p_type: fx.typeKey, p_record: id, p_step: fx.stepKey, p_reason: " " })).error?.code).toBe("22023")
            const back = await rpc(fx.asked, "approval_take_back", { p_type: fx.typeKey, p_record: id, p_step: fx.stepKey, p_reason: "Wrong request" })
            expect(back.error).toBeNull()
            expect((await fx.fields(id)).state).toBe("waiting")
            ;({ answers } = await engineRows(id))
            expect(answers).toHaveLength(2)
            expect(answers.every((a) => a.cleared_at !== null)).toBe(true)
            expect(answers.at(-1).cleared_reason).toBe("Wrong request")
            expect(await waitingFor(fx.asked, id)).toBe(true)
            expect((await rpc(fx.notAsked, "approval_take_back", { p_type: fx.typeKey, p_record: id, p_step: fx.stepKey, p_reason: "x" })).error).not.toBeNull()
        })

        it.runIf(fx.oldPathRoutes)("answers through the engine when the module's own button is used, once", async () => {
            const id = await fx.open()
            expect((await fx.oldPath(id, fx.asked, fx.yes)).error).toBeNull()
            expect((await fx.fields(id)).state).toBe(fx.yes)
            const { approvals, answers } = await engineRows(id)
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe(fx.yes)
            const held = answers.filter((a) => a.cleared_at === null)
            expect(held).toHaveLength(1)
            expect(held[0].answered_by).toBe(ids[fx.asked])
        })

        it.skipIf(fx.oldPathRoutes)("refuses the module's old decision function, and saves nothing", async () => {
            const id = await fx.open()
            const error = await errorOf(() => fx.oldPath(id, fx.asked, fx.yes))
            expect(error?.message).toMatch(OLD_PATH_REFUSED)
            expect((await fx.fields(id)).state).toBe("waiting")
            const { approvals, answers } = await engineRows(id)
            expect(approvals[0].state).toBe("waiting")
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(0)
        })

        it("refuses a direct write to the module's fields (an old copy of the app), and saves nothing", async () => {
            const id = await fx.open()
            await forRecord(fx.asked, id) // the Approval already exists from opening
            const error = await errorOf(() => fx.oldFieldWrite(id, fx.yes))
            expect(error?.message).toMatch(OLD_PATH_REFUSED)
            expect((await fx.fields(id)).state).toBe("waiting")
            const { approvals, answers } = await engineRows(id)
            expect(approvals[0].state).toBe("waiting")
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(0)
        })

        it("hides the Approval from someone who cannot read the record", async () => {
            const id = await fx.open()
            expect(await forRecord(fx.cannotRead, id)).toBeNull()
        })
    })
}
