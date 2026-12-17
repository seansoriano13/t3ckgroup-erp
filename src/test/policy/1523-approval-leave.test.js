/**
 * Time off (SIL leave, LWOP, Offset) through the approval engine (#1523, spec #1508, ADR 0057): the shared
 * contract suite for each type, plus the checks only Time off has. Above all, the same request leaves the
 * same balances and the same records through the engine as through the old way.
 * 20270101152300_1523_approval_leave.sql, 20270102118000_1523_approval_leave_review_fixes.sql
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

const TYPES = {
    sil_leave: { table: "sil_leaves", decide: "decide_sil_leave_decision", undo: "undo_sil_leave_decision", cancel: "cancel_sil_leave", base: "SIL_LEAVE_APPROVAL", balance: "sil_hours_balance" },
    lwop_leave: { table: "lwop_leaves", decide: "decide_lwop_leave_decision", undo: "undo_lwop_leave_decision", cancel: "cancel_lwop_leave", base: "LWOP_LEAVE_APPROVAL", balance: null },
    offset_leave: { table: "offset_leaves", decide: "decide_offset_leave_decision", undo: "undo_offset_leave_decision", cancel: "withdraw_offset_leave", base: "OFFSET_LEAVE_APPROVAL", balance: "offset_hours_balance" },
}
const dayIn = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
const FAR_DATE = dayIn(30) // in the future, so a withdrawal is before any cut-off
const NEXT_DATE = dayIn(31)
const STATUS = { PENDING: "waiting", APPROVED: "approved", REJECTED: "declined", CANCELLED: "cancelled" }
const created = []

/** One leave group of one or more days. Seeded with the service role, as the other Time off tests do. */
async function makeLeave(type, { employeeId = ids.dealOwner, headId = null, dates = [FAR_DATE], hours = 8, hash = "seeded-hash" } = {}) {
    const groupId = crypto.randomUUID()
    const rows = dates.map((date) => ({
        employee_id: employeeId,
        date,
        hours,
        reason: "[policy-tier] Leave",
        status: "PENDING",
        leave_group_id: groupId,
        application_hash: hash,
        head_id: headId,
        head_status: headId ? "PENDING" : "APPROVED",
    }))
    const { error } = await svc().from(TYPES[type].table).insert(rows)
    if (error) throw new Error(`seeding ${type}: ${error.message}`)
    created.push([type, groupId])
    return groupId
}

const rowsOf = async (type, groupId) =>
    (await svc().from(TYPES[type].table).select("*").eq("leave_group_id", groupId).order("date")).data ?? []

const setBalance = async (employeeId, hours) => {
    const { error } = await svc().from("employees")
        .update({ offset_hours_balance: hours, sil_hours_balance: hours, employment_status: "Regular" }).eq("id", employeeId)
    if (error) throw new Error(error.message)
}
const balanceOf = async (employeeId) => {
    const { data } = await svc().from("employees").select("offset_hours_balance, sil_hours_balance").eq("id", employeeId).single()
    return { offset: Number(data.offset_hours_balance), sil: Number(data.sil_hours_balance) }
}

/** Everything about a group that a balance, a printed form or a report reads, without the clock. */
const snapshot = async (type, groupId, employeeId = ids.dealOwner) => {
    const rows = await rowsOf(type, groupId)
    const keep = ["date", "hours", "status", "hr_notes", "hr_processed_by", "approval_hash", "hr_signature_version",
        "approval_credits_snapshot", "approved_hours", "head_status", "head_note", "head_id", "head_signature_version",
        "hr_override", "recorded_by_hr", "application_hash", "employee_signature_version"]
    return {
        rows: rows.map((r) => Object.fromEntries(keep.filter((k) => k in r).map((k) => [k, r[k] ?? null]))),
        balance: await balanceOf(employeeId),
        stamped: rows.map((r) => [r.hr_processed_at !== null, r.head_decided_at !== null]),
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
const answer = (type, who, id, step, a, reason = null, detail = {}) =>
    rpc(who, "approval_answer", { p_type: type, p_record: id, p_step: step, p_answer: a, p_reason: reason, p_detail: detail })
const takeBack = (type, who, id, step, reason) =>
    rpc(who, "approval_take_back", { p_type: type, p_record: id, p_step: step, p_reason: reason })
const waitingFor = async (type, who, id) =>
    ((await rpc(who, "approval_waiting_for_me", { p_type: type })).data ?? []).some((r) => r.record_id === id)

const cleanUp = async () => {
    for (const [type, id] of created.splice(0)) {
        await svc().from("notifications").delete().eq("reference_id", id)
        await svc().from(TYPES[type].table).delete().eq("leave_group_id", id)
    }
    for (const type of Object.keys(TYPES)) await purgeEngine(type)
}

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
        asked: "hr",
        notAsked: "ordinary",
        cannotRead: "outsider",
        canChange: true,
        silentBells: 0, // the old way tells HR from the app, not from the database
        setup: () => setBalance(ids.dealOwner, 100),
        teardown: cleanUp,
        open: () => makeLeave(type),
        twoStep: {
            steps: ["head", "hr"],
            open: () => makeLeave(type, { headId: ids.head }),
            answerFirst: async (id) => {
                const { error } = await svc().from(t.table)
                    .update({ head_status: "APPROVED", head_decided_at: new Date().toISOString(), head_id: ids.head }).eq("leave_group_id", id)
                if (error) throw error
            },
            answerLast: async (id) => {
                const r = await rpc("hr", t.decide, { p_group_id: id, p_status: "APPROVED", p_hr_notes: null, p_hr_id: ids.hr })
                if (r.error) throw new Error(r.error.message)
            },
        },
        fields: async (id) => {
            const r = (await rowsOf(type, id))[0]
            return { state: STATUS[r.status], by: r.hr_processed_by, reason: r.hr_notes }
        },
        breakApply: (id) => svc().from(t.table).delete().eq("leave_group_id", id),
        bells: async (id, who) =>
            (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", `${t.base}_NEEDED`).eq("recipient_id", ids[who])).data,
        oldPath: (id, who, a, reason = null) =>
            rpc(who, t.decide, { p_group_id: id, p_status: a === "approved" ? "APPROVED" : "REJECTED", p_hr_notes: reason, p_hr_id: ids[who] }),
        oldFieldWrite: async (id, a) => {
            const { error } = await svc().from(t.table)
                .update({ status: a === "approved" ? "APPROVED" : "REJECTED", hr_processed_by: ids.hr, hr_processed_at: new Date().toISOString() })
                .eq("leave_group_id", id)
            if (error) throw error
        },
    })
}

// ---------------------------------------------------------------------------
// Only Time off
// ---------------------------------------------------------------------------
describe("Time off through the engine", () => {
    beforeAll(async () => {
        await ensureCastLoaded()
        for (const type of Object.keys(TYPES)) await setMode(type, "live")
    })
    afterEach(cleanUp)
    afterAll(async () => {
        for (const type of Object.keys(TYPES)) await setMode(type, "off")
        await cleanUp()
    })

    // The old way and the engine, for the same request. Each runs on a fresh group with the same balance.
    const bothWays = async (type, { dates, hours, balance, headId = null, old, engine }) => {
        const out = {}
        for (const way of ["old", "engine"]) {
            await setBalance(ids.dealOwner, balance)
            await setMode(type, way === "engine" ? "live" : "off")
            const id = await makeLeave(type, { dates, hours, headId })
            await (way === "old" ? old : engine)(id)
            out[way] = await snapshot(type, id)
            if (way === "engine") out.engineId = id
        }
        await setMode(type, "live")
        return out
    }
    const oldDecide = (type, status, notes = null, hours = null) => (id) =>
        rpc("hr", TYPES[type].decide, { p_group_id: id, p_status: status, p_hr_notes: notes, p_hr_id: ids.hr, ...(type === "offset_leave" ? { p_approved_hours: hours } : {}) })
            .then((r) => { if (r.error) throw new Error(r.error.message) })
    const engineDecide = (type, a, reason = null, detail = {}) => async (id) => {
        const r = await answer(type, "hr", id, "hr", a, reason, detail)
        if (r.error) throw new Error(r.error.message)
    }

    for (const type of Object.keys(TYPES)) {
        describe(type, () => {
            it("leaves the same balances and records when approved, over a range of days answered together", async () => {
                const r = await bothWays(type, {
                    dates: [FAR_DATE, NEXT_DATE], hours: 4, balance: 50,
                    old: oldDecide(type, "APPROVED"), engine: engineDecide(type, "approved"),
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.rows.map((x) => x.status)).toEqual(["APPROVED", "APPROVED"])
                if (TYPES[type].balance) expect(r.engine.balance[type === "sil_leave" ? "sil" : "offset"]).toBe(42)
            })

            it("leaves the same balances and records when declined", async () => {
                const r = await bothWays(type, {
                    balance: 50, old: oldDecide(type, "REJECTED", "No cover"), engine: engineDecide(type, "declined", "No cover"),
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.rows[0].status).toBe("REJECTED")
                expect(r.engine.balance.offset).toBe(50)
            })

            it("leaves the same balances and records when undone", async () => {
                const r = await bothWays(type, {
                    balance: 50,
                    old: async (id) => {
                        await oldDecide(type, "APPROVED")(id)
                        const u = await rpc("hr", TYPES[type].undo, { p_group_id: id, p_hr_id: ids.hr })
                        if (u.error) throw new Error(u.error.message)
                    },
                    engine: async (id) => {
                        await engineDecide(type, "approved")(id)
                        const u = await takeBack(type, "hr", id, "hr", "Wrong request")
                        if (u.error) throw new Error(u.error.message)
                    },
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.rows[0].status).toBe("PENDING")
                expect(r.engine.balance.offset).toBe(50)
                expect(r.engine.balance.sil).toBe(50)
                const { approvals } = await engineRows(type, r.engineId)
                expect(approvals[0].state).toBe("waiting")
            })

            it("leaves the same balances and records when withdrawn by the applicant, and the engine follows", async () => {
                const t = TYPES[type]
                const withdraw = async (id) => {
                    const row = (await rowsOf(type, id))[0]
                    const w = await rpc("dealOwner", t.cancel, { p_leave_id: row.id, p_employee_id: ids.dealOwner })
                    if (w.error) throw new Error(w.error.message)
                }
                const r = await bothWays(type, {
                    balance: 50,
                    old: async (id) => { await oldDecide(type, "APPROVED")(id); await withdraw(id) },
                    engine: async (id) => { await engineDecide(type, "approved")(id); await withdraw(id) },
                })
                expect(r.engine).toEqual(r.old)
                expect(r.engine.rows[0].status).toBe("CANCELLED")
                expect(r.engine.balance.offset).toBe(50)
                const { approvals, answers } = await engineRows(type, r.engineId)
                expect(approvals[0].state).toBe("cancelled")
                expect(answers.length).toBeGreaterThanOrEqual(1) // what was answered stays on record
            })

            it("refuses an answer from the applicant, even when they are HR or the head", async () => {
                const own = await makeLeave(type, { employeeId: ids.hr })
                const e1 = await answer(type, "hr", own, "hr", "approved")
                expect(e1.error?.code).toBe("42501")
                expect(await waitingFor(type, "hr", own)).toBe(false)
                const asHead = await makeLeave(type, { employeeId: ids.head, headId: ids.head })
                const e2 = await answer(type, "head", asHead, "head", "approved")
                expect(e2.error?.code).toBe("42501")
                expect((await rowsOf(type, asHead))[0].head_status).toBe("PENDING")
            })
        })
    }

    describe("hours", () => {
        it("offset: HR approving fewer hours leaves the same balances and records", async () => {
            const r = await bothWays("offset_leave", {
                dates: [FAR_DATE, NEXT_DATE], hours: 4, balance: 50,
                old: oldDecide("offset_leave", "APPROVED", null, 5),
                engine: engineDecide("offset_leave", "approved", null, { approved_hours: 5 }),
            })
            expect(r.engine).toEqual(r.old)
            expect(r.engine.balance.offset).toBe(45)
            expect(r.engine.rows.reduce((s, x) => s + Number(x.approved_hours), 0)).toBe(5)
        })

        it("not enough hours refuses the whole answer, with nothing saved", async () => {
            for (const type of ["offset_leave", "sil_leave"]) {
                await setBalance(ids.dealOwner, 3)
                const id = await makeLeave(type, { dates: [FAR_DATE, NEXT_DATE], hours: 4 })
                const { error } = await answer(type, "hr", id, "hr", "approved")
                expect(error).not.toBeNull()
                expect(error.message).toMatch(/only has/)
                expect((await rowsOf(type, id)).map((x) => x.status)).toEqual(["PENDING", "PENDING"])
                expect((await balanceOf(ids.dealOwner))[type === "sil_leave" ? "sil" : "offset"]).toBe(3)
                const { approvals, answers } = await engineRows(type, id)
                expect(approvals[0].state).toBe("waiting")
                expect(answers.filter((a) => a.detail?.filled_in !== true)).toHaveLength(0)
            }
        })

        it("offset: HR may approve more than the requested hours, and that many are spent", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeLeave("offset_leave", { hours: 4 })
            const { error } = await answer("offset_leave", "hr", id, "hr", "approved", null, { approved_hours: 5 })
            expect(error).toBeNull()
            const [row] = await rowsOf("offset_leave", id)
            expect(row.status).toBe("APPROVED")
            expect(Number(row.approved_hours)).toBe(5)
            expect((await balanceOf(ids.dealOwner)).offset).toBe(45)
        })

        it("offset: more than the employee's balance is still refused", async () => {
            await setBalance(ids.dealOwner, 4)
            const id = await makeLeave("offset_leave", { hours: 4 })
            const { error } = await answer("offset_leave", "hr", id, "hr", "approved", null, { approved_hours: 5 })
            expect(error?.message).toMatch(/only has/)
            expect((await rowsOf("offset_leave", id))[0].status).toBe("PENDING")
            expect((await balanceOf(ids.dealOwner)).offset).toBe(4)
        })
    })

    describe("the department head", () => {
        for (const type of Object.keys(TYPES)) {
            it(`${type}: the head says yes, then HR; leaves the same records as the old way`, async () => {
                const r = await bothWays(type, {
                    balance: 50, headId: ids.head,
                    old: async (id) => {
                        const { error } = await svc().from(TYPES[type].table)
                            .update({ head_status: "APPROVED", head_decided_at: new Date().toISOString(), head_id: ids.head }).eq("leave_group_id", id)
                        if (error) throw error
                        await oldDecide(type, "APPROVED")(id)
                    },
                    engine: async (id) => {
                        expect(await waitingFor(type, "head", id)).toBe(true)
                        expect(await waitingFor(type, "hr", id)).toBe(true) // HR may answer for the head, as today
                        const h = await answer(type, "head", id, "head", "approved")
                        expect(h.error).toBeNull()
                        await engineDecide(type, "approved")(id)
                    },
                })
                expect(r.engine.rows).toEqual(r.old.rows)
                expect(r.engine.balance).toEqual(r.old.balance)
                expect(r.engine.rows[0]).toMatchObject({ head_status: "APPROVED", head_id: ids.head, hr_override: false, status: "APPROVED" })
            })

            it(`${type}: a head's no needs a reason, stays with HR, keeps its reason, and HR may override it with a reason`, async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeLeave(type, { headId: ids.head })
                expect((await answer(type, "head", id, "head", "declined", "  ")).error?.code).toBe("22023")
                expect((await answer(type, "head", id, "head", "declined", "Short-staffed")).error).toBeNull()
                let row = (await rowsOf(type, id))[0]
                expect(row).toMatchObject({ head_status: "REJECTED", head_note: "Short-staffed", status: "PENDING" })
                const { approvals } = await engineRows(type, id)
                expect(approvals[0].state).toBe("waiting")
                expect(await waitingFor(type, "hr", id)).toBe(true) // still with HR
                // The head's answer stands: no second answer from the head.
                expect((await answer(type, "head", id, "head", "approved")).error).not.toBeNull()
                // HR overriding needs a reason.
                expect((await answer(type, "hr", id, "hr", "approved")).error?.message).toMatch(/needs a reason/)
                expect((await rowsOf(type, id))[0].status).toBe("PENDING")
                expect((await answer(type, "hr", id, "hr", "approved", "Cover found")).error).toBeNull()
                row = (await rowsOf(type, id))[0]
                expect(row).toMatchObject({ status: "APPROVED", hr_override: true, hr_notes: "Cover found", head_status: "REJECTED", head_note: "Short-staffed" })
            })

            it(`${type}: HR may decline after the head's no, and that ends it`, async () => {
                const id = await makeLeave(type, { headId: ids.head })
                await answer(type, "head", id, "head", "declined", "No")
                expect((await answer(type, "hr", id, "hr", "declined", "Agreed")).error).toBeNull()
                expect((await rowsOf(type, id))[0]).toMatchObject({ status: "REJECTED", hr_override: type === "lwop_leave" })
                const { approvals } = await engineRows(type, id)
                expect(approvals[0].state).toBe("declined")
            })

            it(`${type}: HR cannot approve over a head who has not answered; nothing is saved (#1523 review)`, async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeLeave(type, { headId: ids.head })
                const refused = await answer(type, "hr", id, "hr", "approved", "In a hurry")
                expect(refused.error?.code).toBe("22023")
                expect(refused.error.message).toMatch(/not the one waiting/)
                expect((await rowsOf(type, id))[0]).toMatchObject({ status: "PENDING", head_status: "PENDING", hr_override: false })
            })

            it(`${type}: an answer from a stale page is refused, and the newer decision stands (#1523 review)`, async () => {
                await setBalance(ids.dealOwner, 50)
                const id = await makeLeave(type)
                // Someone else decided it since the page was opened.
                expect((await answer(type, "hr", id, "hr", "declined", "No cover")).error).toBeNull()
                const stale = await rpc("hr", "approval_answer", {
                    p_type: type, p_record: id, p_step: "hr", p_answer: "approved", p_reason: null, p_detail: {}, p_seen_state: "waiting",
                })
                expect(stale.error?.code).toBe("AP409")
                expect(stale.error.message).toMatch(/already answered/)
                expect((await rowsOf(type, id))[0]).toMatchObject({ status: "REJECTED", hr_notes: "No cover" })
            })

            it(`${type}: someone who is not the head, HR or staff cannot answer the head step`, async () => {
                const id = await makeLeave(type, { headId: ids.head })
                expect((await answer(type, "ordinary", id, "head", "approved")).error?.code).toBe("42501")
                expect((await answer(type, "subHead", id, "head", "approved")).error?.code).toBe("42501")
            })

            it(`${type}: the head step is skipped when no head was routed`, async () => {
                const id = await makeLeave(type)
                const view = (await rpc("hr", "approval_for_record", { p_type: type, p_record: id })).data
                expect(view.steps.map((s) => s.key)).toEqual(["hr"])
            })
        }
    })

    describe("an old copy of the app, while Live", () => {
        it("the old head update and the old HR decision reach the engine once each", async () => {
            await setBalance(ids.dealOwner, 50)
            const id = await makeLeave("offset_leave", { headId: ids.head })
            const c = await clientFor("head")
            const { error } = await c.from("offset_leaves").update({ head_status: "APPROVED", head_note: null, head_decided_at: new Date().toISOString() }).eq("leave_group_id", id)
            expect(error).toBeNull()
            let { approvals, answers } = await engineRows("offset_leave", id)
            expect(approvals[0]).toMatchObject({ state: "waiting", current_step: 2 })
            expect(answers.filter((a) => a.cleared_at === null && a.step_key === "head")).toHaveLength(1)
            const d = await rpc("hr", "decide_offset_leave_decision", { p_group_id: id, p_status: "APPROVED", p_hr_notes: null, p_hr_id: ids.hr })
            expect(d.error).toBeNull()
            ;({ approvals, answers } = await engineRows("offset_leave", id))
            expect(approvals).toHaveLength(1)
            expect(approvals[0].state).toBe("approved")
            expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(2)
            // And an undo through the old path clears the HR answer.
            await rpc("hr", "undo_offset_leave_decision", { p_group_id: id, p_hr_id: ids.hr })
            ;({ approvals, answers } = await engineRows("offset_leave", id))
            expect(approvals[0].state).toBe("waiting")
            expect(answers.filter((a) => a.cleared_at === null && a.step_key === "hr")).toHaveLength(0)
        })
    })

    describe("HR recording a leave after the fact", () => {
        it("works as today, and the engine holds it as approved with no difference", async () => {
            const id = await makeLeave("lwop_leave")
            const rec = await rpc("hr", "record_lwop_leave_as_approved", { p_group_id: id, p_hr_id: ids.hr })
            expect(rec.error).toBeNull()
            expect((await rowsOf("lwop_leave", id))[0]).toMatchObject({ status: "APPROVED", recorded_by_hr: true })
            const { approvals } = await engineRows("lwop_leave", id)
            expect(approvals[0].state).toBe("approved")
            const { data: diff } = await svc().rpc("approval_agreement_check", { p_type: "lwop_leave" })
            expect((diff ?? []).filter((d) => d.record_id === id)).toEqual([])
        })
    })

    describe("who may read, and the agreement check", () => {
        it("the applicant, the routed head and HR read the Approval; others do not", async () => {
            const id = await makeLeave("sil_leave", { headId: ids.head })
            const read = async (who) => (await rpc(who, "approval_for_record", { p_type: "sil_leave", p_record: id })).data
            expect(await read("dealOwner")).not.toBeNull()
            expect(await read("head")).not.toBeNull()
            expect(await read("hr")).not.toBeNull()
            expect(await read("outsider")).toBeNull()
        })

        it("the applicant never sees the waiting list entry for their own request", async () => {
            const id = await makeLeave("sil_leave", { employeeId: ids.hr })
            expect(await waitingFor("sil_leave", "hr", id)).toBe(false)
            expect(await waitingFor("sil_leave", "leaveManager", id)).toBe(true)
        })

        it("finds no difference across a head yes, a head no and an HR answer", async () => {
            await setBalance(ids.dealOwner, 50)
            const a = await makeLeave("offset_leave", { headId: ids.head })
            const b = await makeLeave("offset_leave", { headId: ids.head })
            await answer("offset_leave", "head", a, "head", "approved")
            await answer("offset_leave", "head", b, "head", "declined", "No")
            await answer("offset_leave", "hr", a, "hr", "approved")
            const { data } = await svc().rpc("approval_agreement_check", { p_type: "offset_leave" })
            expect((data ?? []).filter((d) => [a, b].includes(d.record_id))).toEqual([])
        })
    })
})
