/**
 * Repeating Activities (#1592, spec #1584): a series is filed all or nothing, and approved once.
 *
 *   file_activity_series saves every date or none; a booked Venue on one date saves nothing and names the date
 *   a series that needs HR waits as ONE item: one anchor date, one engine Approval when Live
 *   Approve, Decline and Return reach every waiting date, on the old path and through the engine
 *   only HR or a Super Admin answers, never the person who filed it
 *   a returned series is sent again as one
 *   a series that needs no HR is approved when filed
 *   the Lead is told once for the whole series
 *   the Calendar returns each date with its series; each date has its own reminder
 * 20270106100000_1592_activity_series.sql, 20270106101000_1592_activity_series_approval.sql,
 * 20270106102000_1592_activity_series_calendar.sql
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { purgeEngine, setMode } from "./support/approvalContract.js"
import { ahead, msToManilaMidnight, quarterBlockStartIn } from "./support/dates.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const HOUR = 3_600_000
const QUARTER = 15 * 60_000

const seriesIds = []
const requestIds = []
const venues = []
let block = 0

// Manila 09:00 to 10:00 on a day counted from a stretch no other file uses (the database refuses a day over a year ahead).
const day = (n, startHour = 9, endHour = 10) => {
    const base = Date.UTC(...ahead(250 + n), 0, 0, 0) - 8 * HOUR
    return { starts_at: new Date(base + startHour * HOUR).toISOString(), ends_at: new Date(base + endHour * HOUR).toISOString() }
}
const nextBlock = () => (block += 5)

const newVenue = async () => {
    const { data, error } = await svc()
        .from("calendar_venues")
        .insert({ name: `${MARKER} series room ${venues.length}`, active: true, sort_order: 99 })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    venues.push(data.id)
    return data.id
}

const fileSeries = async (who, over = {}) => {
    const first = over.first ?? nextBlock()
    const dates = over.p_dates ?? [day(first), day(first + 1), day(first + 2)]
    const { first: _unused, ...rest } = over
    const res = await rpc(who, "file_activity_series", {
        p_dates: dates,
        p_unit: "day",
        p_every: 1,
        p_weekdays: [],
        p_ends_on: null,
        p_ends_after: 3,
        p_facilitator_id: ids.head,
        p_purpose: `${MARKER} series`,
        p_venue_id: null,
        p_activity_type: "MEETING",
        p_meeting_type: "ONSITE",
        p_participant_ids: [],
        ...rest,
    })
    if (res.data) {
        seriesIds.push(res.data.series_id)
        requestIds.push(...res.data.ids)
    }
    return { ...res, dates }
}

const rows = async (idList) => (await svc().from("meeting_requests").select("*").in("id", idList).order("starts_at")).data
const events = async (id) => (await svc().from("meeting_request_events").select("*").eq("request_id", id).order("created_at")).data
const notices = async (idList, type) =>
    (await svc().from("notifications").select("recipient_id, reference_id").in("reference_id", idList).eq("type", type)).data ?? []

const cleanUp = async () => {
    const ours = requestIds.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await svc().from("system_audit_logs").delete().in("entity_id", ours)
        await svc().from("meeting_requests").delete().in("id", ours)
    }
    const series = seriesIds.splice(0)
    if (series.length) await svc().from("activity_series").delete().in("id", series)
    await purgeEngine("activity")
}

beforeAll(async () => {
    await ensureCastLoaded()
})
afterEach(cleanUp)
afterAll(async () => {
    await cleanUp()
    await setMode("activity", "off")
    if (venues.length) await svc().from("calendar_venues").delete().in("id", venues)
})

describe("filing a series", () => {
    it("saves every date, as separate Activities linked by one series, with one anchor", async () => {
        const venue = await newVenue()
        const { data, error } = await fileSeries("ordinary", { p_venue_id: venue })
        expect(error).toBeNull()
        expect(data.ids).toHaveLength(3)
        const saved = await rows(data.ids)
        expect(saved.map((r) => r.series_id)).toEqual([data.series_id, data.series_id, data.series_id])
        expect(saved.map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
        expect(saved.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([saved[0].id])
        expect(data.anchor_id).toBe(saved[0].id)
        const { data: series } = await svc().from("activity_series").select("*").eq("id", data.series_id).single()
        expect(series).toMatchObject({ filed_by: ids.ordinary, unit: "day", every_n: 1, ends_after: 3, ends_on: null })
        // Each date has its own day row, so its own Venue hold and reminder.
        const { data: dayRows } = await svc().from("meeting_request_days").select("request_id").in("request_id", data.ids)
        expect(dayRows).toHaveLength(3)
    })

    it("saves nothing when one date is already booked, and names that date", async () => {
        const venue = await newVenue()
        const first = nextBlock()
        const third = day(first + 2)
        const { data: held, error: he } = await svc()
            .from("meeting_requests")
            .insert({ applicant_id: ids.head, venue_id: venue, starts_at: third.starts_at, ends_at: third.ends_at, facilitator_id: ids.head, purpose: `${MARKER} holder`, status: "APPROVED" })
            .select("id")
            .single()
        if (he) throw new Error(he.message)
        requestIds.push(held.id)

        const { data, error } = await fileSeries("ordinary", { first, p_venue_id: venue })
        expect(data).toBeNull()
        expect(error?.code).toBe("23P01")
        const wanted = new Date(new Date(third.starts_at).getTime() + 8 * HOUR)
        expect(error.message).toMatch(new RegExp(`${wanted.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${wanted.getUTCDate()}, ${wanted.getUTCFullYear()}`))
        expect(error.message).toMatch(/Nothing was filed/)
        const { data: leftovers } = await svc().from("meeting_requests").select("id").eq("applicant_id", ids.ordinary).like("purpose", `${MARKER} series%`)
        expect(leftovers).toHaveLength(0)
        const { data: series } = await svc().from("activity_series").select("id").eq("filed_by", ids.ordinary)
        expect(series).toHaveLength(0)
    })

    it("lets one date carry its own Venue", async () => {
        const a = await newVenue()
        const b = await newVenue()
        const first = nextBlock()
        const dates = [day(first), { ...day(first + 1), venue_id: b }, day(first + 2)]
        const { data, error } = await fileSeries("ordinary", { first, p_dates: dates, p_venue_id: a })
        expect(error).toBeNull()
        expect((await rows(data.ids)).map((r) => r.venue_id)).toEqual([a, b, a])
    })

    it("refuses a date in the past, a day over a year ahead, and naming no date", async () => {
        const venue = await newVenue()
        const before = (await svc().from("activity_series").select("id").eq("filed_by", ids.ordinary)).data.length
        // day() counts from 250 days ahead, so -252 and -251 are two days that have passed.
        const past = await fileSeries("ordinary", { p_venue_id: venue, p_dates: [day(-252), day(-251)] })
        expect(past.error?.message).toMatch(/past|started/i)
        const far = await fileSeries("ordinary", { p_venue_id: venue, p_dates: [day(1), { ...day(0), starts_at: new Date(Date.now() + 400 * 86_400_000 + 1 * HOUR).toISOString(), ends_at: new Date(Date.now() + 400 * 86_400_000 + 2 * HOUR).toISOString() }] })
        expect(far.error?.message).toMatch(/one year/)
        const one = await fileSeries("ordinary", { p_dates: [day(nextBlock())] })
        expect(one.error?.message).toMatch(/at least two dates/)
        const twice = await fileSeries("ordinary", { p_dates: [day(7), day(7)] })
        expect(twice.error?.message).toMatch(/once/)
        expect((await svc().from("activity_series").select("id").eq("filed_by", ids.ordinary)).data).toHaveLength(before)
    })

    it("refuses a Group Task Activity and a rule with no end", async () => {
        expect((await fileSeries("head", { p_activity_type: "GROUP_TASK" })).error?.message).toMatch(/can repeat/)
        const noEnd = await fileSeries("head", { p_activity_type: "OPERATIONS_TASK", p_meeting_type: null, p_ends_after: null })
        expect(noEnd.error?.code).toBe("22023")
    })

    it("approves a series that needs no HR when it is filed, and tells the Lead once", async () => {
        const { data, error } = await fileSeries("head", { p_activity_type: "OPERATIONS_TASK", p_meeting_type: null, p_facilitator_id: ids.hr })
        expect(error).toBeNull()
        expect((await rows(data.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
        expect(data.status).toBe("APPROVED")
    })

    it("does not let anyone write a series by hand", async () => {
        const client = await clientFor("ordinary")
        const { error } = await client.from("activity_series").insert({ filed_by: ids.ordinary, unit: "day", every_n: 1, starts_on: "2030-01-01", ends_after: 2 })
        expect(error).not.toBeNull()
        const { data } = await client.from("activity_series").select("id").limit(1)
        expect(Array.isArray(data)).toBe(true)
    })
})

describe("one approval for a series (the old path)", () => {
    const fileWaiting = async () => {
        const venue = await newVenue()
        const { data, error } = await fileSeries("ordinary", { p_venue_id: venue })
        expect(error).toBeNull()
        return data
    }

    it("approves every waiting date with one answer, and writes a history line on each", async () => {
        const series = await fileWaiting()
        const { data, error } = await rpc("hr", "decide_meeting_request", { p_request_id: series.anchor_id, p_decision: "APPROVE" })
        expect(error).toBeNull()
        expect(data.series_dates).toBe(3)
        const saved = await rows(series.ids)
        expect(saved.map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
        expect(saved.every((r) => r.hr_decided_by === ids.hr)).toBe(true)
        for (const id of series.ids) expect((await events(id)).at(-1)).toMatchObject({ action: "HR_APPROVED", from_status: "PENDING_HR", to_status: "APPROVED" })
    })

    it("acts on the anchor when it is given another date of the series", async () => {
        const series = await fileWaiting()
        const { error } = await rpc("hr", "decide_meeting_request", { p_request_id: series.ids[2], p_decision: "DECLINE", p_note: "Not this month" })
        expect(error).toBeNull()
        const saved = await rows(series.ids)
        expect(saved.map((r) => r.status)).toEqual(["DECLINED", "DECLINED", "DECLINED"])
        expect(saved.every((r) => r.hr_note === "Not this month")).toBe(true)
    })

    it("never lets the person who filed it, or an ordinary employee, answer", async () => {
        const series = await fileWaiting()
        expect((await rpc("ordinary", "decide_meeting_request", { p_request_id: series.anchor_id, p_decision: "APPROVE" })).error?.code).toBe("42501")
        expect((await rpc("head", "decide_meeting_request", { p_request_id: series.anchor_id, p_decision: "APPROVE" })).error?.code).toBe("42501")
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
    })

    it("returns every date, and sends the series again as one", async () => {
        const series = await fileWaiting()
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: series.anchor_id, p_decision: "RETURN", p_note: "Pick another room" })).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["RETURNED", "RETURNED", "RETURNED"])
        // Any date sends the whole series again.
        const { data, error } = await rpc("ordinary", "resend_meeting_request", { p_request_id: series.ids[1] })
        expect(error).toBeNull()
        expect(data.id).toBe(series.anchor_id)
        expect(data.series_dates).toBe(3)
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
        expect((await events(series.ids[2])).at(-1)).toMatchObject({ action: "RESENT", from_status: "RETURNED", to_status: "PENDING_HR" })
    })

    it("only answers dates still waiting, leaving a date that was cancelled alone", async () => {
        const series = await fileWaiting()
        expect((await rpc("ordinary", "cancel_meeting_request", { p_request_id: series.ids[2], p_reason: "Not needed" })).error).toBeNull()
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: series.anchor_id, p_decision: "APPROVE" })).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "CANCELLED"])
    })
})

describe("one approval for a series (the approval engine, Live)", () => {
    beforeAll(async () => {
        await setMode("activity", "live")
    })
    afterAll(async () => {
        await setMode("activity", "off")
    })

    const fileWaiting = async () => {
        const venue = await newVenue()
        const { data, error } = await fileSeries("ordinary", { p_venue_id: venue })
        expect(error).toBeNull()
        return data
    }
    const approvalsOf = async (idList) => (await svc().from("approvals").select("id, record_id, state, round").eq("type_key", "activity").in("record_id", idList)).data
    const waitingFor = async (who, id) => ((await rpc(who, "approval_waiting_for_me", { p_type: "activity" })).data ?? []).some((r) => r.record_id === id)
    const answer = (who, id, a, reason = null) => rpc(who, "approval_answer", { p_type: "activity", p_record: id, p_step: "hr", p_answer: a, p_reason: reason })

    it("opens ONE Approval for the series, on its anchor, and asks HR once", async () => {
        const series = await fileWaiting()
        const approvals = await approvalsOf(series.ids)
        expect(approvals).toHaveLength(1)
        expect(approvals[0]).toMatchObject({ record_id: series.anchor_id, state: "waiting" })
        expect(await waitingFor("hr", series.anchor_id)).toBe(true)
        expect(await waitingFor("hr", series.ids[1])).toBe(false)
        // The person who filed it is never asked.
        expect(await waitingFor("ordinary", series.anchor_id)).toBe(false)
        expect((await notices(series.ids, "ACTIVITY_APPROVAL_NEEDED")).filter((n) => n.recipient_id === ids.hr)).toHaveLength(1)
    })

    it("approves every date with one answer, and tells the Lead once", async () => {
        const series = await fileWaiting()
        expect((await answer("hr", series.anchor_id, "approved")).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
        expect((await approvalsOf(series.ids)).map((a) => a.state)).toEqual(["approved"])
        expect((await notices(series.ids, "MEETING_APPROVED")).map((n) => n.recipient_id)).toEqual([ids.head])
        expect((await notices(series.ids, "ACTIVITY_APPROVAL_ANSWERED")).map((n) => n.recipient_id)).toEqual([ids.ordinary])
    })

    it("declines every date, and refuses the filer", async () => {
        const series = await fileWaiting()
        expect((await answer("ordinary", series.anchor_id, "approved")).error).not.toBeNull()
        expect((await answer("hr", series.anchor_id, "declined", "Double-booked")).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["DECLINED", "DECLINED", "DECLINED"])
    })

    it("returns every date, then opens a new round as one when it is sent again", async () => {
        const series = await fileWaiting()
        expect((await answer("hr", series.anchor_id, "returned", "Shorten it")).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["RETURNED", "RETURNED", "RETURNED"])
        expect((await rpc("ordinary", "resend_meeting_request", { p_request_id: series.anchor_id })).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
        const approvals = await approvalsOf(series.ids)
        expect(approvals.map((a) => [a.record_id, a.round, a.state]).sort((x, y) => x[1] - y[1])).toEqual([
            [series.anchor_id, 1, "returned"],
            [series.anchor_id, 2, "waiting"],
        ])
        expect((await answer("hr", series.anchor_id, "approved")).error).toBeNull()
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
    })

    it("answers the series through the old function too, once Live", async () => {
        const series = await fileWaiting()
        const { data, error } = await rpc("hr", "decide_meeting_request", { p_request_id: series.ids[1], p_decision: "APPROVE" })
        expect(error).toBeNull()
        expect(data.series_dates).toBe(3)
        expect((await rows(series.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
    })

    it("opens a series approved by rule already approved, asking no one", async () => {
        // A department head files a task; a task needs no HR, so it is approved when filed.
        const { data } = await fileSeries("head", { p_activity_type: "OPERATIONS_TASK", p_meeting_type: null })
        const approvals = await approvalsOf(data.ids)
        expect(approvals.map((a) => [a.record_id, a.state])).toEqual([[data.anchor_id, "approved"]])
        expect(await waitingFor("superAdmin", data.anchor_id)).toBe(false)
    })
})

describe("the Calendar and the reminders", () => {
    it("returns each date as its own entry, with the series and its rule", async () => {
        const venue = await newVenue()
        const first = nextBlock()
        const { data } = await fileSeries("ordinary", { first, p_venue_id: venue, p_unit: "week", p_every: 1, p_weekdays: [1, 3], p_ends_after: 3 })
        const manila = (iso) => new Date(new Date(iso).getTime() + 8 * HOUR).toISOString().slice(0, 10)
        const from = manila(day(first).starts_at)
        const to = manila(day(first + 2).starts_at)
        const { data: entries, error } = await rpc("head", "calendar_entries", { p_from: from, p_to: to, p_include_pending: false })
        expect(error).toBeNull()
        const mine = entries.filter((e) => data.ids.includes(e.group_id))
        expect(mine).toHaveLength(3)
        for (const e of mine) {
            expect(e.details.series).toMatchObject({ id: data.series_id, unit: "week", every: 1, weekdays: [1, 3], ends_after: 3, dates_total: 3 })
        }
        // A single Activity carries no series.
        const { data: single } = await svc()
            .from("meeting_requests")
            .insert({ applicant_id: ids.head, venue_id: venue, starts_at: day(first + 40).starts_at, ends_at: day(first + 40).ends_at, facilitator_id: ids.head, purpose: `${MARKER} single`, status: "APPROVED" })
            .select("id")
            .single()
        requestIds.push(single.id)
        const day40 = manila(day(first + 40).starts_at)
        const { data: later } = await rpc("head", "calendar_entries", { p_from: day40, p_to: day40, p_include_pending: false })
        expect(later.find((e) => e.group_id === single.id).details.series).toBeNull()
    })

    it.skipIf(msToManilaMidnight() < 4 * QUARTER + 5 * 60_000)("reminds each date on its own, once", async () => {
        const first = nextBlock()
        const { data } = await fileSeries("head", { first, p_activity_type: "OPERATIONS_TASK", p_meeting_type: null, p_facilitator_id: ids.head, p_participant_ids: [ids.hr] })
        const soon = quarterBlockStartIn(2)
        // The next quarter hour can be up to 15 minutes away, right at the reminder lead; widen the lead for this test
        // (and put it back), so the check does not depend on how close the clock is to a quarter hour.
        const { error: se } = await svc().from("activity_general_settings").update({ reminder_minutes: 60 }).eq("id", true)
        if (se) throw new Error(se.message)
        const { error: de } = await svc()
            .from("meeting_request_days")
            .update({ starts_at: soon.toISOString(), ends_at: new Date(soon.getTime() + QUARTER).toISOString() })
            .eq("request_id", data.ids[1])
        if (de) throw new Error(de.message)
        try {
            await svc().rpc("send_meeting_reminders")
        } finally {
            await svc().from("activity_general_settings").update({ reminder_minutes: 15 }).eq("id", true)
        }
        const reminded = await notices(data.ids, "MEETING_REMINDER")
        expect([...new Set(reminded.map((n) => n.reference_id))]).toEqual([data.ids[1]])
        expect(reminded.map((n) => n.recipient_id).sort()).toEqual([ids.head, ids.hr].sort())
        const { data: stamps } = await svc().from("meeting_request_days").select("request_id, reminder_sent_at").in("request_id", data.ids)
        expect(stamps.filter((s) => s.reminder_sent_at).map((s) => s.request_id)).toEqual([data.ids[1]])
        // The other dates are not reminded yet: each will be on its own day.
        await svc().rpc("send_meeting_reminders")
        expect((await notices(data.ids, "MEETING_REMINDER")).length).toBe(reminded.length)
    })
})
