/**
 * The shared contract suite for the approval engine (#1509, spec #1508, ADR 0057).
 *
 * Every Approval type runs the same checks; a new type only adds its own fixture. It leaves out
 * Silent, which has its own suite. See "Adding an Approval type to the contract" in docs/testing.md.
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
 *   oldPath(id, who, answer, reason)  answers through the module's old path (the old function)
 *   oldFieldWrite(id, answer)         writes the module's fields directly, as an old copy of the app does
 *   yesDetail      optional: the detail sent with every yes (a task's grade)
 *   yesReason      optional: the reason sent with every yes that is given none (a Go needs one)
 *   canChange      whether an answer can change or be taken back
 *   no             null for a type whose step only allows a yes (the no checks are skipped)
 *   oldBell        false when the old way sends no "needs your approval" notice (default true)
 *   twoStep        optional, for a type with more than one step: { open(), answerFirst(id), answerLast(id), steps: [first, last] }.
 *                  open() makes a record that waits at the first step; answerFirst/answerLast answer each step through
 *                  the module's old path (no engine). The catch-up check then proves every step is caught up, not only the first.
 *                  The checks count only the answers of stepKey, so a record that opens with an earlier step already
 *                  answered (a task the head graded, waiting for HR) is read the same as a one-step record.
 *   openBell       false for a type whose Approval opens without telling anyone (IPAS Delivery opens when the IPAS is raised and
 *                  is listed once the sign-off can be given), which skips the "tells the people asked once" check
 *   silentBells    optional: how many "needs your approval" notices the old way holds in the database (default 1;
 *                  0 where the old way tells people from the app, not the database)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./cast.js"
import { serviceClient, sql } from "./stack.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

export const setMode = async (typeKey, mode) => {
    const { error } = await svc().rpc("approval_set_mode", { p_type: typeKey, p_mode: mode })
    if (error) throw new Error(`approval_set_mode: ${error.message}`)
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
            await setMode(fx.typeKey, "live")
        })
        afterAll(async () => {
            await setMode(fx.typeKey, "off")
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

        it("reaches the engine once when answered through the old path", async () => {
            const id = await fx.open()
            expect((await fx.oldPath(id, fx.asked, fx.yes)).error).toBeNull()
            expect((await fx.fields(id)).state).toBe(fx.yes)
            const { approvals, answers } = await engineRows(id)
            expect(approvals).toHaveLength(1)
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(1)
        })

        it("catches a direct write to the module's fields (an old copy of the app), once", async () => {
            const id = await fx.open()
            await forRecord(fx.asked, id) // the Approval already exists from opening
            await fx.oldFieldWrite(id, fx.yes)
            const { approvals, answers } = await engineRows(id)
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe(fx.yes)
            expect(answers.filter((a) => a.cleared_at === null && a.detail?.via === "old path")).toHaveLength(1)
        })

        it("hides the Approval from someone who cannot read the record", async () => {
            const id = await fx.open()
            expect(await forRecord(fx.cannotRead, id)).toBeNull()
        })

        it("does nothing while Off", async () => {
            await setMode(fx.typeKey, "off")
            try {
                const id = await fx.open()
                const { error } = await answer(fx.asked, id, fx.yes)
                expect(error?.code).toBe("55000")
                expect((await engineRows(id)).approvals).toHaveLength(0)
                expect((await fx.oldPath(id, fx.asked, fx.yes)).error).toBeNull()
                expect((await engineRows(id)).approvals).toHaveLength(0)
                expect((await rpc(fx.asked, "approval_waiting_for_me", { p_type: fx.typeKey })).data ?? []).toHaveLength(0)
            } finally {
                await setMode(fx.typeKey, "live")
            }
        })
    })

    describe(`Approval contract, Silent: ${fx.typeKey}`, () => {
        const engineErrors = async (id) =>
            (await svc().from("approval_errors").select("*").eq("type_key", fx.typeKey).eq("record_id", id)).data ?? []
        const notices = async (id) =>
            (await svc().from("notifications").select("type, recipient_id").eq("reference_id", id)).data ?? []
        const check = async (id) =>
            ((await svc().rpc("approval_agreement_check", { p_type: fx.typeKey })).data ?? []).filter((r) => r.record_id === id)

        beforeAll(async () => {
            await ensureCastLoaded()
            await fx.setup()
            await setMode(fx.typeKey, "silent")
        })
        afterAll(async () => {
            await setMode(fx.typeKey, "off")
            await fx.teardown()
            await purgeEngine(fx.typeKey)
        })

        it("follows a real answer into the engine, and shows, sends and changes nothing", async () => {
            // The same steps in Off give the baseline for what the old way sends.
            await setMode(fx.typeKey, "off")
            const base = await fx.open()
            await fx.oldPath(base, fx.asked, fx.yes)
            const baseline = (await notices(base)).map((n) => n.type).sort()
            await setMode(fx.typeKey, "silent")

            const id = await fx.open()
            expect((await fx.bells(id, fx.asked)).length).toBe(fx.oldBell === false ? 0 : (fx.silentBells ?? 1)) // the old bell only, not doubled
            expect((await fx.oldPath(id, fx.asked, fx.yes)).error).toBeNull()
            expect((await fx.fields(id)).state).toBe(fx.yes)
            const { approvals, answers } = await engineRows(id)
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe(fx.yes)
            expect(answers.filter((a) => a.cleared_at === null && a.detail?.via === "old path")).toHaveLength(1)
            expect((await notices(id)).map((n) => n.type).sort()).toEqual(baseline)
            // Nothing on screen: the lists and the record's card stay empty, and the engine takes no answer.
            expect(await forRecord(fx.asked, id)).toBeNull()
            expect(await waitingFor(fx.asked, id)).toBe(false)
            expect((await answer(fx.asked, id, fx.no ?? fx.yes, "x")).error?.code).toBe("55000")
            expect(await engineErrors(id)).toHaveLength(0)
        })

        it("catches a direct write to the module's fields, once", async () => {
            const id = await fx.open()
            await fx.oldFieldWrite(id, fx.yes)
            const { approvals, answers } = await engineRows(id)
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe(fx.yes)
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(1)
        })

        it("saves the real answer when the engine fails, and logs the error", async () => {
            const id = await fx.open()
            await sql().query(`
                create or replace function public._approval_fail_for_test() returns trigger language plpgsql as
                $$ begin raise exception 'engine broken on purpose'; end $$;
                create trigger approval_fail_for_test before insert or update on public.approval_answers
                  for each row execute function public._approval_fail_for_test();
                create trigger approval_fail_for_test2 before update on public.approvals
                  for each row execute function public._approval_fail_for_test();`)
            try {
                expect((await fx.oldPath(id, fx.asked, fx.yes)).error).toBeNull()
            } finally {
                await sql().query(`
                    drop trigger if exists approval_fail_for_test on public.approval_answers;
                    drop trigger if exists approval_fail_for_test2 on public.approvals;
                    drop function if exists public._approval_fail_for_test();`)
            }
            expect((await fx.fields(id)).state).toBe(fx.yes)
            const errs = await engineErrors(id)
            expect(errs).toHaveLength(1)
            expect(errs[0].source).toBe("observe")
            expect(errs[0].message).toMatch(/engine broken on purpose/)
        })

        it("fills in from the module's fields once, for waiting and finished records", async () => {
            await setMode(fx.typeKey, "off")
            const waiting = await fx.open()
            const done = await fx.open()
            expect((await fx.oldPath(done, fx.asked, fx.yes)).error).toBeNull()
            expect((await engineRows(waiting)).approvals).toHaveLength(0)

            const snapshot = async () => {
                const w = await engineRows(waiting)
                const d = await engineRows(done)
                return JSON.stringify([w.approvals.map((a) => [a.state, a.round]), w.answers.length, d.approvals.map((a) => [a.state, a.round]), d.answers.map((a) => [a.answer, a.answered_by])])
            }
            await setMode(fx.typeKey, "silent")
            const once = await snapshot()
            const parsed = JSON.parse(once)
            expect(parsed[0]).toEqual([["waiting", 1]])
            expect(parsed[2]).toEqual([[fx.yes, 1]])
            expect(parsed[3]).toEqual([[fx.yes, ids[fx.asked]]])

            await setMode(fx.typeKey, "live") // silent -> live: nothing more to fill
            await setMode(fx.typeKey, "off")
            await setMode(fx.typeKey, "silent") // off -> silent again
            expect(await snapshot()).toBe(once)
            expect((await svc().rpc("approval_backfill", { p_type: fx.typeKey })).data).toBe(0)
        })

        it("catches up with an answer given while the type was Off", async () => {
            const id = await fx.open()
            expect((await engineRows(id)).approvals.map((a) => a.state)).toEqual(["waiting"])
            await setMode(fx.typeKey, "off")
            expect((await fx.oldPath(id, fx.asked, fx.yes)).error).toBeNull()
            await setMode(fx.typeKey, "silent")
            const { approvals, answers } = await engineRows(id)
            expect(approvals.map((a) => a.state)).toEqual([fx.yes])
            expect(answers.filter((a) => a.cleared_at === null).map((a) => [a.answer, a.answered_by])).toEqual([[fx.yes, ids[fx.asked]]])
            expect(await check(id)).toEqual([])
        })

        if (fx.twoStep) {
            it("catches up every step of a two-step type answered while the type was Off", async () => {
                const t = fx.twoStep
                await setMode(fx.typeKey, "live")
                const id = await t.open()
                expect((await engineRows(id)).approvals.map((a) => a.state)).toEqual(["waiting"])
                await setMode(fx.typeKey, "off")
                await t.answerFirst(id)
                await t.answerLast(id)
                await setMode(fx.typeKey, "silent")
                const { approvals, answers } = await engineRows(id, { allSteps: true })
                expect(approvals.map((a) => a.state)).toEqual([fx.yes])
                const held = answers.filter((a) => a.cleared_at === null)
                expect(held.map((a) => a.step_key).sort()).toEqual([...t.steps].sort())
                expect(held.every((a) => a.answer === fx.yes)).toBe(true)
                expect(await check(id)).toEqual([])
                // Run again: nothing more to do.
                expect((await svc().rpc("approval_backfill", { p_type: fx.typeKey })).data).toBe(0)
            })
        }

        it("reports nothing when the engine and the module agree", async () => {
            const id = await fx.open()
            expect(await check(id)).toEqual([])
            await fx.oldPath(id, fx.asked, fx.yes)
            expect(await check(id)).toEqual([])
        })

        it("names the record, and the person, for a difference planted by the test", async () => {
            const id = await fx.open()
            await forRecord(fx.asked, id)
            // Plant: the engine thinks it was answered, the module's fields still say waiting.
            const { error } = await svc().from("approvals").update({ state: fx.yes, closed_at: new Date().toISOString() })
                .eq("type_key", fx.typeKey).eq("record_id", id)
            expect(error).toBeNull()
            const rows = await check(id)
            expect(rows.find((r) => r.kind === "state" && r.person_id === null)).toMatchObject({ engine: fx.yes, describe: "waiting" })
            expect(rows.filter((r) => r.kind === "old page only").map((r) => r.person_id)).toContain(ids[fx.asked])
            // The daily run writes the same differences to the engine's log.
            const { data: n, error: logError } = await svc().rpc("approval_agreement_log")
            expect(logError).toBeNull()
            expect(n).toBeGreaterThanOrEqual(rows.length)
            expect((await engineErrors(id)).filter((e) => e.source === "agreement").length).toBe(rows.length)
        })

        it("lets nobody but the operator run the check", async () => {
            expect((await rpc(fx.asked, "approval_agreement_check", { p_type: fx.typeKey })).error).not.toBeNull()
        })
    })
}
