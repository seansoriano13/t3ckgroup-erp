/**
 * Activities through the approval engine (#1515, spec #1508, ADR 0057): the shared contract suite for the
 * type, plus the checks only Activities have. The same answer leaves the same Activity, history line and
 * Calendar hold through the engine as through the old way.
 * 20270101171000_1515_approval_activity.sql
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"
import { MARKER } from "./support/rows.js"

const TYPE = "activity"
const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const STATE = { PENDING_HR: "waiting", APPROVED: "approved", DECLINED: "declined", RETURNED: "returned", CANCELLED: "cancelled" }
const created = []
let venue
let slot = 0

// One day per request, far ahead, so nothing ever clashes with another file or another request.
const seed = async (status = "PENDING_HR", { applicant = "ordinary", venueId = undefined, at = null } = {}) => {
    slot += 1
    const start = at ?? new Date(Date.UTC(2034, 0, 1, 1, 0, 0) + slot * 86_400_000)
    const end = new Date(start.getTime() + 15 * 60_000)
    const { data, error } = await svc()
        .from("meeting_requests")
        .insert({
            applicant_id: ids[applicant],
            venue_id: venueId === undefined ? venue : venueId,
            starts_at: start.toISOString(),
            ends_at: end.toISOString(),
            facilitator_id: ids.head,
            purpose: `${MARKER} activity`,
            status,
            head_id: null,
        })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    return data.id
}

const row = async (id) => (await svc().from("meeting_requests").select("*").eq("id", id).single()).data
const events = async (id) => (await svc().from("meeting_request_events").select("*").eq("request_id", id).order("created_at")).data
const engineRows = async (id) => {
    const { data: approvals } = await svc().from("approvals").select("*").eq("type_key", TYPE).eq("record_id", id).order("round")
    const ap = approvals ?? []
    const { data: answers } = ap.length
        ? await svc().from("approval_answers").select("*").in("approval_id", ap.map((a) => a.id)).order("answered_at")
        : { data: [] }
    return { approvals: ap, answers: answers ?? [] }
}
const answer = (who, id, a, reason = null) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: "hr", p_answer: a, p_reason: reason })
const waitingFor = async (who, id) =>
    ((await rpc(who, "approval_waiting_for_me", { p_type: TYPE })).data ?? []).some((r) => r.record_id === id)
const notices = async (id, type) =>
    (await svc().from("notifications").select("recipient_id, type, message").eq("reference_id", id).eq("type", type)).data ?? []

const cleanUp = async () => {
    const ours = created.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await svc().from("system_audit_logs").delete().in("entity_id", ours)
        await svc().from("meeting_requests").delete().in("id", ours)
    }
    await purgeEngine(TYPE)
}

beforeAll(async () => {
    await ensureCastLoaded()
    const { data } = await svc().from("calendar_venues").select("id").eq("name", "Admin Office").single()
    venue = data.id
})

runApprovalContract({
    typeKey: TYPE,
    stepKey: "hr",
    yes: "approved",
    no: "declined",
    asked: "hr",
    notAsked: "ordinary",
    cannotRead: "outsider",
    canChange: false,
    silentBells: 0, // the old way tells HR from the app, not from the database
    setup: async () => {},
    teardown: cleanUp,
    open: () => seed("PENDING_HR"),
    fields: async (id) => {
        const r = await row(id)
        return { state: STATE[r.status], by: r.hr_decided_by, reason: r.hr_note }
    },
    breakApply: (id) => svc().from("meeting_requests").delete().eq("id", id),
    bells: async (id, who) =>
        (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", "ACTIVITY_APPROVAL_NEEDED").eq("recipient_id", ids[who])).data,
    oldPath: (id, who, a, reason = null) =>
        rpc(who, "decide_meeting_request", { p_request_id: id, p_decision: a === "approved" ? "APPROVE" : "DECLINE", p_note: a === "approved" ? null : (reason ?? "No") }),
    oldFieldWrite: async (id, a) => {
        const { error } = await svc()
            .from("meeting_requests")
            .update({ status: a === "approved" ? "APPROVED" : "DECLINED", hr_decided_by: ids.hr, hr_decided_at: new Date().toISOString() })
            .eq("id", id)
        if (error) throw error
    },
})

describe("Activities through the engine", () => {
    beforeAll(async () => {
        await setMode(TYPE, "live")
    })
    afterEach(cleanUp)
    afterAll(async () => {
        await setMode(TYPE, "off")
        await cleanUp()
    })

    it("lets HR approve, decline and return, with the same fields and history line as the old way", async () => {
        const a = await seed()
        const b = await seed()
        const c = await seed()
        expect((await answer("hr", a, "approved")).error).toBeNull()
        expect((await answer("hr", b, "declined", "Double-booked by a client visit")).error).toBeNull()
        expect((await answer("hr", c, "returned", "Shorten it to one hour")).error).toBeNull()
        expect(await row(a)).toMatchObject({ status: "APPROVED", hr_decided_by: ids.hr })
        expect(await row(b)).toMatchObject({ status: "DECLINED", hr_note: "Double-booked by a client visit" })
        expect(await row(c)).toMatchObject({ status: "RETURNED", return_note: "Shorten it to one hour", returned_by: ids.hr })
        expect((await events(a)).map((e) => [e.action, e.from_status, e.to_status])).toEqual([["HR_APPROVED", "PENDING_HR", "APPROVED"]])
        expect((await events(c)).at(-1)).toMatchObject({ action: "HR_RETURNED", note: "Shorten it to one hour" })
        const audit = await svc().from("system_audit_logs").select("id").eq("entity_type", "MEETING_REQUEST").eq("entity_id", a)
        expect(audit.data).toHaveLength(1)
    })

    it("refuses a decline or a return without a reason", async () => {
        const id = await seed()
        for (const a of ["declined", "returned"]) {
            const { error } = await answer("hr", id, a, "  ")
            expect(error?.code).toBe("22023")
            expect(error.message).toMatch(/needs a reason/)
        }
        expect((await row(id)).status).toBe("PENDING_HR")
    })

    it("tells the person who filed it each answer, with its reason, and no one twice", async () => {
        const a = await seed()
        const b = await seed()
        const c = await seed()
        await answer("hr", a, "approved")
        await answer("hr", b, "declined", "Not this week")
        await answer("hr", c, "returned", "Add the guest list")
        for (const [id, word] of [[a, "approved"], [b, "declined"], [c, "returned"]]) {
            const told = await notices(id, "ACTIVITY_APPROVAL_ANSWERED")
            expect(told.map((n) => n.recipient_id)).toEqual([ids.ordinary])
            expect((await svc().from("notifications").select("title").eq("reference_id", id).eq("type", "ACTIVITY_APPROVAL_ANSWERED")).data[0].title).toMatch(new RegExp(word))
        }
        expect((await notices(b, "ACTIVITY_APPROVAL_ANSWERED"))[0].message).toMatch(/Not this week/)
        // The Lead hears they are on it once approved, as today; a decline tells them nothing.
        expect((await notices(a, "MEETING_APPROVED")).map((n) => n.recipient_id)).toEqual([ids.head])
        expect(await notices(b, "MEETING_APPROVED")).toHaveLength(0)
    })

    it("waits for HR again after a Return is sent again, as a new round, and keeps the first round", async () => {
        const id = await seed()
        expect((await answer("hr", id, "returned", "Shorten it")).error).toBeNull()
        let { approvals } = await engineRows(id)
        expect(approvals.map((a) => [a.round, a.state])).toEqual([[1, "returned"]])
        expect(await waitingFor("hr", id)).toBe(false)

        // The applicant sends it again (the old function; the engine sees it through Observe).
        const sent = await rpc("ordinary", "resend_meeting_request", { p_request_id: id })
        expect(sent.error).toBeNull()
        ;({ approvals } = await engineRows(id))
        expect(approvals.map((a) => [a.round, a.state])).toEqual([[1, "returned"], [2, "waiting"]])
        expect(await waitingFor("hr", id)).toBe(true)
        expect(await waitingFor("ordinary", id)).toBe(false)
        // HR is asked again, once more.
        expect(await notices(id, "ACTIVITY_APPROVAL_NEEDED").then((n) => n.filter((x) => x.recipient_id === ids.hr))).toHaveLength(2)

        expect((await answer("hr", id, "approved")).error).toBeNull()
        expect(await row(id)).toMatchObject({ status: "APPROVED" })
        ;({ approvals } = await engineRows(id))
        expect(approvals.map((a) => [a.round, a.state])).toEqual([[1, "returned"], [2, "approved"]])
    })

    it("opens an Activity approved by rule already approved, and asks no one", async () => {
        const id = await seed("APPROVED", { applicant: "hr" })
        const { approvals, answers } = await engineRows(id)
        expect(approvals.map((a) => a.state)).toEqual(["approved"])
        expect(answers.map((a) => [a.answer, a.answered_by, a.detail?.by_rule])).toEqual([["approved", null, true]])
        expect(await waitingFor("hr", id)).toBe(false)
        expect(await waitingFor("superAdmin", id)).toBe(false)
        expect(await notices(id, "ACTIVITY_APPROVAL_NEEDED")).toHaveLength(0)
    })

    it("never lets the person who filed it approve their own", async () => {
        const id = await seed("PENDING_HR", { applicant: "hr" })
        expect(await waitingFor("hr", id)).toBe(false)
        expect(await waitingFor("superAdmin", id)).toBe(true)
        const own = await answer("hr", id, "approved")
        expect(own.error?.code).toBe("42501")
        const old = await rpc("hr", "decide_meeting_request", { p_request_id: id, p_decision: "APPROVE", p_note: null })
        expect(old.error?.code).toBe("42501")
        expect((await row(id)).status).toBe("PENDING_HR")
        expect((await answer("superAdmin", id, "approved")).error).toBeNull()
    })

    it("stops waiting when it is cancelled, by the applicant or by HR", async () => {
        const a = await seed()
        const b = await seed()
        expect(await waitingFor("hr", a)).toBe(true)
        expect((await rpc("ordinary", "cancel_meeting_request", { p_request_id: a, p_reason: null })).error).toBeNull()
        expect((await rpc("hr", "cancel_meeting_request", { p_request_id: b, p_reason: "Room needed" })).error).toBeNull()
        for (const id of [a, b]) {
            expect(await waitingFor("hr", id)).toBe(false)
            expect((await engineRows(id)).approvals.map((x) => x.state)).toEqual(["cancelled"])
            expect((await answer("hr", id, "approved")).error).not.toBeNull()
        }
    })

    it("still refuses a double-booked venue", async () => {
        const at = new Date(Date.UTC(2035, 0, 1, 1, 0, 0))
        await seed("PENDING_HR", { at })
        await expect(seed("PENDING_HR", { at })).rejects.toThrow(/already booked/i)
    })

    it("keeps the old function and the engine in step: an old-path answer is not asked for again", async () => {
        const id = await seed()
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: id, p_decision: "RETURN", p_note: "Fix the time" })).error).toBeNull()
        expect(await row(id)).toMatchObject({ status: "RETURNED", return_note: "Fix the time" })
        const { approvals, answers } = await engineRows(id)
        expect(approvals.map((a) => a.state)).toEqual(["returned"])
        expect(answers.filter((a) => a.cleared_at === null).map((a) => [a.answer, a.reason])).toEqual([["returned", "Fix the time"]])
        expect((await events(id)).filter((e) => e.action === "HR_RETURNED")).toHaveLength(1)
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: id, p_decision: "APPROVE", p_note: null })).error?.message).toMatch(/not waiting/)
    })
})
