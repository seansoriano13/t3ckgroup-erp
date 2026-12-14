/**
 * Overtime and Undertime through the approval engine (#1524, spec #1508, ADR 0057): the shared contract suite for
 * each type, plus the checks only these two have. Above all, the same request leaves the same hours, credits and
 * records through the engine as through the old way: approved, fewer hours, declined, undone, and a head overridden.
 * 20270102113000_1524_approval_overtime_undertime.sql
 *
 * NOTE: written without a local database; the first run is the PR check.
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

const TYPES = {
    overtime: {
        table: "overtime_requests", decide: "decide_overtime_request", undo: "undo_overtime_decision", base: "OVERTIME_APPROVAL",
        yes: "APPROVED_OFFSET", yesDetail: { credit: "offset" },
    },
    undertime: {
        table: "undertime_requests", decide: "decide_undertime_request", undo: "undo_undertime_decision", base: "UNDERTIME_APPROVAL",
        yes: "APPROVED", yesDetail: {},
    },
}
const STATUS = (s) => (s === "PENDING" ? "waiting" : s.startsWith("APPROVED") ? "approved" : s === "REJECTED" ? "declined" : "cancelled")
let dayCounter = 0
const nextDate = () => new Date(Date.now() + (40 + dayCounter++) * 86400000).toISOString().slice(0, 10)
const created = []

/** One request, seeded with the service role as the other Time off tests do. */
async function makeRequest(type, { employeeId = ids.dealOwner, headId = null, hours = 4 } = {}) {
    const { data, error } = await svc().from(TYPES[type].table).insert({
        employee_id: employeeId,
        date: nextDate(),
        hours,
        reason: "[policy-tier] Request",
        status: "PENDING",
        application_hash: "seeded-hash",
        head_id: headId,
        head_status: headId ? "PENDING" : "APPROVED",
    }).select("id").single()
    if (error) throw new Error(`seeding ${type}: ${error.message}`)
    created.push([type, data.id])
    return data.id
}

const rowOf = async (type, id) => (await svc().from(TYPES[type].table).select("*").eq("id", id).single()).data

const setBalance = async (employeeId, hours) => {
    const { error } = await svc().from("employees").update({ offset_hours_balance: hours }).eq("id", employeeId)
    if (error) throw new Error(error.message)
}
const balanceOf = async (employeeId) =>
    Number((await svc().from("employees").select("offset_hours_balance").eq("id", employeeId).single()).data.offset_hours_balance)

/** Everything about a request that a balance, a printed form or a report reads, without the clock. */
const snapshot = async (type, id, employeeId = ids.dealOwner) => {
    const r = await rowOf(type, id)
    const keep = ["hours", "status", "hr_notes", "hr_processed_by", "approval_hash", "hr_signature_version",
        "approval_credits_snapshot", "approved_hours", "head_status", "head_note", "head_id", "head_signature_version",
        "hr_override", "application_hash", "employee_signature_version"]
    return {
        row: Object.fromEntries(keep.filter((k) => k in r).map((k) => [k, r[k] ?? null])),
        balance: await balanceOf(employeeId),
        stamped: [r.hr_processed_at !== null, r.head_decided_at !== null],
    }
}

const engineRows = async (type, id) => {
    const { data: approvals } = await svc().from("approvals").select("*").eq("type_key", type).eq("record_id", id)
    const ap = approvals ?? []
    const { data: answers } = ap.length
        ? await svc().from("approval_answers").select("*").in("approval_id", ap.map((a) => a.id)).order("answered_at")
        : { data: [] }
    return { approvals: ap, answers: answers ?? [] }
}
const answer = (type, who, id, step, a, reason = null, detail = {}, extra = {}) =>
    rpc(who, "approval_answer", { p_type: type, p_record: id, p_step: step, p_answer: a, p_reason: reason, p_detail: detail, ...extra })
const takeBack = (type, who, id, step, reason) =>
    rpc(who, "approval_take_back", { p_type: type, p_record: id, p_step: step, p_reason: reason })
const waitingFor = async (type, who, id) =>
    ((await rpc(who, "approval_waiting_for_me", { p_type: type })).data ?? []).some((r) => r.record_id === id)

const cleanUp = async () => {
    for (const [type, id] of created.splice(0)) {
        await svc().from("notifications").delete().eq("reference_id", id)
        await svc().from(TYPES[type].table).delete().eq("id", id)
    }
    for (const type of Object.keys(TYPES)) await purgeEngine(type)
}

const oldArgs = (type, id, status, notes, hours, who) => ({
    p_request_id: id, p_status: status, p_approved_hours: hours, p_hr_notes: notes, p_hr_id: ids[who],
})

// ---------------------------------------------------------------------------
// The shared contract suite, for each type. The step asked is HR's (a request filed with no routed head
// has no head step); the head step is covered below.
// ---------------------------------------------------------------------------
for (const [type, t] of Object.entries(TYPES)) {
    runApprovalContract({
        typeKey: type,
        stepKey: "hr",
        yes: "approved",
        no: "declined",
        yesDetail: t.yesDetail,
        asked: "hr",
        notAsked: "ordinary",
        cannotRead: "outsider",
        canChange: true,
        silentBells: 0, // the old way tells HR from the app, not from the database
        setup: () => setBalance(ids.dealOwner, 100),
        teardown: cleanUp,
        open: () => makeRequest(type),
        twoStep: {
            steps: ["head", "hr"],
            open: () => makeRequest(type, { headId: ids.head }),
            answerFirst: async (id) => {
                const { error } = await svc().from(t.table)
                    .update({ head_status: "APPROVED", head_decided_at: new Date().toISOString(), head_id: ids.head }).eq("id", id)
                if (error) throw error
            },
            answerLast: async (id) => {
                const r = await rpc("hr", t.decide, oldArgs(type, id, t.yes, null, null, "hr"))
                if (r.error) throw new Error(r.error.message)
            },
        },
        fields: async (id) => {
            const r = await rowOf(type, id)
            return { state: STATUS(r.status), by: r.hr_processed_by, reason: r.hr_notes }
        },
        breakApply: (id) => svc().from(t.table).delete().eq("id", id),
        bells: async (id, who) =>
            (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", `${t.base}_NEEDED`).eq("recipient_id", ids[who])).data,
        oldPath: (id, who, a, reason = null) =>
            rpc(who, t.decide, oldArgs(type, id, a === "approved" ? t.yes : "REJECTED", reason, null, who)),
        oldFieldWrite: async (id, a) => {
            const { error } = await svc().from(t.table)
                .update({ status: a === "approved" ? t.yes : "REJECTED", hr_processed_by: ids.hr, hr_processed_at: new Date().toISOString() })
                .eq("id", id)
            if (error) throw error
        },
    })
}

// ---------------------------------------------------------------------------
// Only overtime and undertime
// ---------------------------------------------------------------------------
describe("Overtime and undertime through the engine", () => {
    beforeAll(async () => {
        await ensureCastLoaded()
        for (const type of Object.keys(TYPES)) await setMode(type, "live")
    })
    afterEach(cleanUp)
    afterAll(async () => {
        for (const type of Object.keys(TYPES)) await setMode(type, "off")
        await cleanUp()
    })

    // The old way and the engine, for the same request. Each runs on a fresh request with the same balance.
    const bothWays = async (type, { hours, balance, headId = null, old, engine }) => {
        const out = {}
        for (const way of ["old", "engine"]) {
            await setBalance(ids.dealOwner, balance)
            await setMode(type, way === "engine" ? "live" : "off")
            const id = await makeRequest(type, { hours, headId })
            await (way === "old" ? old : engine)(id)
            out[way] = await snapshot(type, id)
            if (way === "engine") out.engineId = id
        }
        await setMode(type, "live")
        return out
    }
    const oldDecide = (type, status, notes = null, hours = null) => (id) =>
        rpc("hr", TYPES[type].decide, oldArgs(type, id, status, notes, hours, "hr")).then((r) => { if (r.error) throw new Error(r.error.message) })
    const engineDecide = (type, a, reason = null, detail = {}) => async (id) => {
        const r = await answer(type, "hr", id, "hr", a, reason, a === "approved" ? { ...TYPES[type].yesDetail, ...detail } : detail)
        if (r.error) throw new Error(r.error.message)
    }

    for (const type of Object.keys(TYPES)) {
        const t = TYPES[type]
        describe(type, () => {
            it("leaves the same hours, credits and records when approved", async () => {
                const r = await bothWays(type, { hours: 4, balance: 50, old: oldDecide(type, t.yes), engine: engineDecide(type, "approved") })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.row.status).toBe(t.yes)
                expect(r.engine.balance).toBe(type === "overtime" ? 54 : 50)
            })

            it("leaves the same hours, credits and records when HR approves fewer hours", async () => {
                const r = await bothWays(type, {
                    hours: 4, balance: 50,
                    old: oldDecide(type, t.yes, null, 3),
                    engine: engineDecide(type, "approved", null, { approved_hours: 3 }),
                })
                expect(r.engine).toEqual(r.old)
                expect(Number(r.engine.row.approved_hours)).toBe(3)
                expect(r.engine.balance).toBe(type === "overtime" ? 53 : 50)
            })

            it("leaves the same hours, credits and records when declined", async () => {
                const r = await bothWays(type, {
                    hours: 4, balance: 50, old: oldDecide(type, "REJECTED", "No cover"), engine: engineDecide(type, "declined", "No cover"),
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.row.status).toBe("REJECTED")
                expect(r.engine.balance).toBe(50)
            })

            it("leaves the same hours, credits and records when undone", async () => {
                const r = await bothWays(type, {
                    hours: 4, balance: 50,
                    old: async (id) => {
                        await oldDecide(type, t.yes)(id)
                        const u = await rpc("hr", t.undo, { p_request_id: id, p_hr_id: ids.hr })
                        if (u.error) throw new Error(u.error.message)
                    },
                    engine: async (id) => {
                        await engineDecide(type, "approved")(id)
                        const u = await takeBack(type, "hr", id, "hr", "Wrong request")
                        if (u.error) throw new Error(u.error.message)
                    },
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.row.status).toBe("PENDING")
                expect(r.engine.balance).toBe(50)
                const { approvals } = await engineRows(type, r.engineId)
                expect(approvals[0].state).toBe("waiting")
            })

            it("leaves the same hours, credits and records when a head's no is overridden", async () => {
                const r = await bothWays(type, {
                    hours: 4, balance: 50, headId: ids.head,
                    old: async (id) => {
                        const { error } = await svc().from(t.table)
                            .update({ head_status: "REJECTED", head_note: "Short-staffed", head_decided_at: new Date().toISOString(), head_id: ids.head, hr_override: true })
                            .eq("id", id)
                        if (error) throw error
                        await oldDecide(type, t.yes, "Cover found")(id)
                    },
                    engine: async (id) => {
                        const h = await answer(type, "head", id, "head", "declined", "Short-staffed")
                        if (h.error) throw new Error(h.error.message)
                        await engineDecide(type, "approved", "Cover found")(id)
                    },
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.row).toMatchObject({ status: t.yes, hr_override: true, head_status: "REJECTED", head_note: "Short-staffed", hr_notes: "Cover found" })
            })

            it("leaves the same records when withdrawn by the applicant, and the engine follows", async () => {
                const withdraw = async (id) => {
                    const c = await clientFor("dealOwner")
                    const { error } = await c.from(t.table).update({ status: "CANCELLED" }).eq("id", id).eq("status", "PENDING")
                    if (error) throw new Error(error.message)
                }
                const r = await bothWays(type, { hours: 4, balance: 50, old: withdraw, engine: withdraw })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.row.status).toBe("CANCELLED")
                const { approvals } = await engineRows(type, r.engineId)
                expect(approvals[0].state).toBe("cancelled")
            })

            it("refuses an answer from the applicant, even when they are HR or the head, and saves nothing", async () => {
                const own = await makeRequest(type, { employeeId: ids.hr })
                const e1 = await answer(type, "hr", own, "hr", "approved", null, t.yesDetail)
                expect(e1.error?.code).toBe("42501")
                expect(await waitingFor(type, "hr", own)).toBe(false)
                expect((await rowOf(type, own)).status).toBe("PENDING")
                const asHead = await makeRequest(type, { employeeId: ids.head, headId: ids.head })
                const e2 = await answer(type, "head", asHead, "head", "approved")
                expect(e2.error?.code).toBe("42501")
                expect((await rowOf(type, asHead)).head_status).toBe("PENDING")
            })

            it("refuses an answer from a stale page: someone already answered it, and nothing changes", async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeRequest(type)
                expect((await answer(type, "hr", id, "hr", "declined", "No")).error).toBeNull()
                const stale = await answer(type, "hr", id, "hr", "approved", null, t.yesDetail, { p_seen_state: "waiting" })
                expect(stale.error?.code).toBe("AP409")
                expect(stale.error.message).toMatch(/already answered/)
                expect((await rowOf(type, id)).status).toBe("REJECTED")
                expect(await balanceOf(ids.dealOwner)).toBe(50)
            })

            it("never deadlocks when the engine and the old path answer the same request at once", async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeRequest(type)
                const both = await Promise.all([
                    answer(type, "leaveManager", id, "hr", "approved", null, t.yesDetail),
                    rpc("hr", t.decide, oldArgs(type, id, t.yes, null, null, "hr")),
                ])
                expect(both.some((r) => r.error?.code === "40P01" || r.error?.code === "40001")).toBe(false)
                expect(both.filter((r) => !r.error).length).toBeGreaterThanOrEqual(1)
                expect((await rowOf(type, id)).status).toBe(t.yes)
                expect(await balanceOf(ids.dealOwner)).toBe(type === "overtime" ? 54 : 50) // credited once
                const { approvals } = await engineRows(type, id)
                expect(approvals).toHaveLength(1)
                expect(approvals[0].state).toBe("approved")
            })
        })
    }

    describe("overtime hours and credits", () => {
        it("a yes must say how the hours are credited, and saves nothing without it", async () => {
            const id = await makeRequest("overtime")
            const { error } = await answer("overtime", "hr", id, "hr", "approved")
            expect(error?.code).toBe("22023")
            expect(error.message).toMatch(/Offset or paid/)
            expect((await rowOf("overtime", id)).status).toBe("PENDING")
            const { approvals, answers } = await engineRows("overtime", id)
            expect(approvals[0].state).toBe("waiting")
            expect(answers.filter((a) => a.detail?.filled_in !== true)).toHaveLength(0)
        })

        it("approved as paid credits nothing to the balance, as the old way", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeRequest("overtime", { hours: 4 })
            expect((await answer("overtime", "hr", id, "hr", "approved", null, { credit: "paid" })).error).toBeNull()
            expect((await rowOf("overtime", id)).status).toBe("APPROVED_PAID")
            expect(await balanceOf(ids.dealOwner)).toBe(50)
        })

        it("HR may approve more than the requested hours, and that many are credited; undo takes them back", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeRequest("overtime", { hours: 4 })
            const { error } = await answer("overtime", "hr", id, "hr", "approved", null, { credit: "offset", approved_hours: 6 })
            expect(error).toBeNull()
            const row = await rowOf("overtime", id)
            expect(row.status).toBe("APPROVED_OFFSET")
            expect(Number(row.approved_hours)).toBe(6)
            expect(await balanceOf(ids.dealOwner)).toBe(56)

            expect((await takeBack("overtime", "hr", id, "hr", "Wrong figure")).error).toBeNull()
            expect((await rowOf("overtime", id)).status).toBe("PENDING")
            expect(await balanceOf(ids.dealOwner)).toBe(50)
        })

        it("more than the requested hours approved as paid credits nothing to the balance", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeRequest("overtime", { hours: 4 })
            const { error } = await answer("overtime", "hr", id, "hr", "approved", null, { credit: "paid", approved_hours: 6 })
            expect(error).toBeNull()
            const row = await rowOf("overtime", id)
            expect(row.status).toBe("APPROVED_PAID")
            expect(Number(row.approved_hours)).toBe(6)
            expect(await balanceOf(ids.dealOwner)).toBe(50)
        })

        it("undoing overtime whose credited hours were already spent is refused, with nothing saved", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeRequest("overtime", { hours: 4 })
            expect((await answer("overtime", "hr", id, "hr", "approved", null, { credit: "offset" })).error).toBeNull()
            expect(await balanceOf(ids.dealOwner)).toBe(54)
            await setBalance(ids.dealOwner, 1) // the credited hours were spent elsewhere
            const before = await engineRows("overtime", id)

            const back = await takeBack("overtime", "hr", id, "hr", "Wrong request")
            expect(back.error?.message).toMatch(/Cannot undo/)
            // Changing the answer is an undo first, so it is refused the same way.
            const change = await answer("overtime", "hr", id, "hr", "declined", "Changed my mind")
            expect(change.error?.message).toMatch(/Cannot undo/)

            const row = await rowOf("overtime", id)
            expect(row.status).toBe("APPROVED_OFFSET")
            expect(Number(row.approved_hours)).toBe(4)
            expect(await balanceOf(ids.dealOwner)).toBe(1)
            const after = await engineRows("overtime", id)
            expect(after.approvals[0].state).toBe("approved")
            expect(after.answers.map((a) => [a.id, a.cleared_at])).toEqual(before.answers.map((a) => [a.id, a.cleared_at]))
        })

        it("undoing overtime approved as paid is allowed whatever the balance", async () => {
            await setBalance(ids.dealOwner, 0)
            const id = await makeRequest("overtime", { hours: 4 })
            await answer("overtime", "hr", id, "hr", "approved", null, { credit: "paid" })
            expect((await takeBack("overtime", "hr", id, "hr", "Wrong request")).error).toBeNull()
            expect((await rowOf("overtime", id)).status).toBe("PENDING")
        })
    })

    describe("the department head", () => {
        for (const type of Object.keys(TYPES)) {
            const t = TYPES[type]
            it(`${type}: the head says yes, then HR; leaves the same records as the old way`, async () => {
                const r = await bothWays(type, {
                    hours: 4, balance: 50, headId: ids.head,
                    old: async (id) => {
                        const { error } = await svc().from(t.table)
                            .update({ head_status: "APPROVED", head_decided_at: new Date().toISOString(), head_id: ids.head }).eq("id", id)
                        if (error) throw error
                        await oldDecide(type, t.yes)(id)
                    },
                    engine: async (id) => {
                        expect(await waitingFor(type, "head", id)).toBe(true)
                        expect(await waitingFor(type, "hr", id)).toBe(true) // HR may answer for the head, as today
                        const h = await answer(type, "head", id, "head", "approved")
                        expect(h.error).toBeNull()
                        await engineDecide(type, "approved")(id)
                    },
                })
                expect(r.engine.row).toEqual(r.old.row)
                expect(r.engine.balance).toEqual(r.old.balance)
                expect(r.engine.row).toMatchObject({ head_status: "APPROVED", head_id: ids.head, hr_override: false, status: t.yes })
            })

            it(`${type}: a head's no needs a reason, stays with HR, keeps its reason, and HR may override it with a reason`, async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeRequest(type, { headId: ids.head })
                expect((await answer(type, "head", id, "head", "declined", "  ")).error?.code).toBe("22023")
                expect((await answer(type, "head", id, "head", "declined", "Short-staffed")).error).toBeNull()
                let row = await rowOf(type, id)
                expect(row).toMatchObject({ head_status: "REJECTED", head_note: "Short-staffed", status: "PENDING" })
                const { approvals } = await engineRows(type, id)
                expect(approvals[0].state).toBe("waiting")
                expect(await waitingFor(type, "hr", id)).toBe(true) // still with HR
                // The head's answer stands: no second answer from the head.
                expect((await answer(type, "head", id, "head", "approved")).error).not.toBeNull()
                // HR overriding needs a reason.
                expect((await answer(type, "hr", id, "hr", "approved", null, t.yesDetail)).error?.message).toMatch(/needs a reason/)
                expect((await rowOf(type, id)).status).toBe("PENDING")
                expect((await answer(type, "hr", id, "hr", "approved", "Cover found", t.yesDetail)).error).toBeNull()
                row = await rowOf(type, id)
                expect(row).toMatchObject({ status: t.yes, hr_override: true, hr_notes: "Cover found", head_status: "REJECTED", head_note: "Short-staffed" })
            })

            it(`${type}: HR may decline after the head's no, and that ends it`, async () => {
                const id = await makeRequest(type, { headId: ids.head })
                await answer(type, "head", id, "head", "declined", "No")
                expect((await answer(type, "hr", id, "hr", "declined", "Agreed")).error).toBeNull()
                expect(await rowOf(type, id)).toMatchObject({ status: "REJECTED", hr_override: false })
                const { approvals } = await engineRows(type, id)
                expect(approvals[0].state).toBe("declined")
            })

            it(`${type}: HR cannot approve over a head who has not answered, even by changing a decline, and nothing is saved`, async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeRequest(type, { headId: ids.head })
                // While waiting, HR's step is not the one asked yet.
                expect((await answer(type, "hr", id, "hr", "approved", "Cover found", t.yesDetail)).error?.code).toBe("22023")
                // HR declines over the pending head through the old function (it allows a no), then tries to change it to a yes.
                const old = await rpc("hr", t.decide, oldArgs(type, id, "REJECTED", "Not needed", null, "hr"))
                expect(old.error).toBeNull()
                const { error } = await answer(type, "hr", id, "hr", "approved", "Cover found", t.yesDetail)
                expect(error?.message).toMatch(/has not answered yet/)
                expect(await rowOf(type, id)).toMatchObject({ status: "REJECTED", hr_override: false, head_status: "PENDING", hr_notes: "Not needed" })
                expect(await balanceOf(ids.dealOwner)).toBe(50)
            })

            it(`${type}: someone who is not the head, HR or staff cannot answer the head step`, async () => {
                const id = await makeRequest(type, { headId: ids.head })
                expect((await answer(type, "ordinary", id, "head", "approved")).error?.code).toBe("42501")
                expect((await answer(type, "subHead", id, "head", "approved")).error?.code).toBe("42501")
            })

            it(`${type}: the head step is skipped when no head was routed`, async () => {
                const id = await makeRequest(type)
                const view = (await rpc("hr", "approval_for_record", { p_type: type, p_record: id })).data
                expect(view.steps.map((s) => s.key)).toEqual(["hr"])
            })
        }
    })

    describe("an old copy of the app, while Live", () => {
        it("the old head update and the old HR decision reach the engine once each, and so does an undo", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeRequest("overtime", { headId: ids.head })
            const c = await clientFor("head")
            const { error } = await c.from("overtime_requests").update({ head_status: "APPROVED", head_note: null, head_decided_at: new Date().toISOString() }).eq("id", id)
            expect(error).toBeNull()
            let { approvals, answers } = await engineRows("overtime", id)
            expect(approvals[0]).toMatchObject({ state: "waiting", current_step: 2 })
            expect(answers.filter((a) => a.cleared_at === null && a.step_key === "head")).toHaveLength(1)
            const d = await rpc("hr", "decide_overtime_request", oldArgs("overtime", id, "APPROVED_OFFSET", null, null, "hr"))
            expect(d.error).toBeNull()
            ;({ approvals, answers } = await engineRows("overtime", id))
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe("approved")
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(2)
            await rpc("hr", "undo_overtime_decision", { p_request_id: id, p_hr_id: ids.hr })
            ;({ approvals, answers } = await engineRows("overtime", id))
            expect(approvals[0].state).toBe("waiting")
            expect(answers.filter((a) => a.cleared_at === null && a.step_key === "hr")).toHaveLength(0)
        })
    })

    describe("who may read, and the agreement check", () => {
        it("the applicant, the routed head and HR read the Approval; others do not", async () => {
            const id = await makeRequest("undertime", { headId: ids.head })
            const read = async (who) => (await rpc(who, "approval_for_record", { p_type: "undertime", p_record: id })).data
            expect(await read("dealOwner")).not.toBeNull()
            expect(await read("head")).not.toBeNull()
            expect(await read("hr")).not.toBeNull()
            expect(await read("outsider")).toBeNull()
        })

        it("the applicant never sees the waiting list entry for their own request", async () => {
            const id = await makeRequest("overtime", { employeeId: ids.hr })
            expect(await waitingFor("overtime", "hr", id)).toBe(false)
            expect(await waitingFor("overtime", "leaveManager", id)).toBe(true)
        })

        for (const type of Object.keys(TYPES)) {
            it(`${type}: finds no difference across a head yes, a head no and an HR answer`, async () => {
                await setBalance(ids.dealOwner, 50)
                const a = await makeRequest(type, { headId: ids.head })
                const b = await makeRequest(type, { headId: ids.head })
                await answer(type, "head", a, "head", "approved")
                await answer(type, "head", b, "head", "declined", "No")
                await answer(type, "hr", a, "hr", "approved", null, TYPES[type].yesDetail)
                const { data } = await svc().rpc("approval_agreement_check", { p_type: type })
                expect((data ?? []).filter((d) => [a, b].includes(d.record_id))).toEqual([])
            })
        }
    })
})
