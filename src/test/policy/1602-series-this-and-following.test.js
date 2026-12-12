/**
 * Repeating Activities (#1602, spec #1584): change or cancel one date of a series, or "this and the following".
 *
 *   one date of a series can be edited or cancelled alone; it stays in the series, marked as changed
 *   the anchor (the one date HR sees, and in the engine its ONE Approval) is moved so no waiting date is stranded:
 *     when the anchor is cancelled, and when an approved date is edited back to HR, on the current path and Live
 *   "this and the following" cancels the chosen date and the later live ones, keeps their history, never touches
 *     earlier dates, ends the old series before the chosen date, and files the new dates as a new series (or one
 *     single Activity), in one transaction: a clash on any new date names it and undoes everything
 *   later dates changed on their own are overwritten
 *   cancelling "this and the following" is one call; HR needs a reason, or nothing is cancelled
 *   a returned series is fixed and sent again in ONE call: all or nothing, each date keeps its day
 * 20270108140000_1602_series_this_and_following.sql
 *
 * Venue, not people, is what makes two dates clash, so each test books its own Venue. Every test starts again from
 * the first day of the stretch below, because the rows it made are removed after each one.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { purgeEngine, setMode } from "./support/approvalContract.js"
import { ahead } from "./support/dates.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const HOUR = 3_600_000

const seriesIds = new Set()
const requestIds = new Set()
const venues = []

// Manila `startHour` to `endHour` on a day counted from a stretch no other file uses (a day over a year ahead is refused).
const day = (n, startHour = 9, endHour = 10) => {
    const base = Date.UTC(...ahead(330 + n), 0, 0, 0) - 8 * HOUR
    return { starts_at: new Date(base + startHour * HOUR).toISOString(), ends_at: new Date(base + endHour * HOUR).toISOString() }
}
const iso = (r) => new Date(r.starts_at).toISOString()
const manilaDay = (iso) => new Date(new Date(iso).getTime() + 8 * HOUR).toISOString().slice(0, 10)

const newVenue = async () => {
    const { data, error } = await svc()
        .from("calendar_venues")
        .insert({ name: `${MARKER} split room ${venues.length}`, active: true, sort_order: 99 })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    venues.push(data.id)
    return data.id
}

const remember = (data) => {
    if (!data) return
    if (data.series_id) seriesIds.add(data.series_id)
    for (const id of data.ids ?? []) requestIds.add(id)
    if (data.id) requestIds.add(data.id)
}

const fileSeries = async (who, over = {}) => {
    const n = over.count ?? 5
    const dates = over.p_dates ?? Array.from({ length: n }, (_, i) => day(i))
    const { count: _c, ...rest } = over
    const res = await rpc(who, "file_activity_series", {
        p_dates: dates,
        p_unit: "day",
        p_every: 1,
        p_weekdays: [],
        p_ends_on: null,
        p_ends_after: dates.length,
        p_facilitator_id: ids.head,
        p_purpose: `${MARKER} series`,
        p_venue_id: null,
        p_activity_type: "MEETING",
        p_meeting_type: "ONSITE",
        p_participant_ids: [],
        ...rest,
    })
    if (res.error) throw new Error(`file_activity_series: ${res.error.message}`)
    remember(res.data)
    return { ...res.data, dates }
}

const approve = async (anchorId) => {
    const { error } = await rpc("hr", "decide_meeting_request", { p_request_id: anchorId, p_decision: "APPROVE" })
    if (error) throw new Error(`decide: ${error.message}`)
}

const rows = async (idList) => (await svc().from("meeting_requests").select("*").in("id", idList).order("starts_at")).data
const events = async (id) => (await svc().from("meeting_request_events").select("*").eq("request_id", id).order("created_at")).data
const anchorOf = async (idList) => (await rows(idList)).find((r) => r.series_anchor)?.id
const seriesRow = async (id) => (await svc().from("activity_series").select("*").eq("id", id).single()).data

const split = (who, requestId, over = {}) => {
    const dates = over.p_dates
    const { p_dates: _d, ...rest } = over
    return rpc(who, "change_activity_series_from", {
        p_request_id: requestId,
        p_dates: dates,
        p_unit: "day",
        p_every: 1,
        p_weekdays: [],
        p_ends_on: null,
        p_ends_after: dates.length,
        p_facilitator_id: ids.head,
        p_purpose: `${MARKER} series changed`,
        p_venue_id: null,
        p_activity_type: "MEETING",
        p_meeting_type: "ONSITE",
        p_participant_ids: [],
        ...rest,
    })
}

const editOne = (who, requestId, when, over = {}) =>
    rpc(who, "edit_meeting_request", {
        p_request_id: requestId,
        p_venue_id: over.p_venue_id ?? null,
        p_starts_at: when.starts_at,
        p_ends_at: when.ends_at,
        p_facilitator_id: ids.head,
        p_purpose: `${MARKER} edited alone`,
        p_meeting_type: "ONSITE",
        p_participant_ids: [],
        p_activity_type: "MEETING",
        ...over,
    })

// Moves a date into the past (the insert-only guard would refuse it at filing). Each call takes its own slot on
// yesterday morning, Manila, so two started dates never meet at one Venue and none crosses Manila midnight.
let pastSlot = 0
const startNow = async (id) => {
    pastSlot += 1
    const y = new Date(Date.now() - 86_400_000)
    const past = new Date(Date.UTC(y.getUTCFullYear(), y.getUTCMonth(), y.getUTCDate(), 1, 0, 0) + pastSlot * 900_000)
    const end = new Date(past.getTime() + 900_000)
    const patch = { starts_at: past.toISOString(), ends_at: end.toISOString() }
    const a = await svc().from("meeting_requests").update(patch).eq("id", id)
    if (a.error) throw new Error(a.error.message)
    const b = await svc().from("meeting_request_days").update(patch).eq("request_id", id)
    if (b.error) throw new Error(b.error.message)
}

const cleanUp = async () => {
    const ours = [...requestIds]
    requestIds.clear()
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await svc().from("system_audit_logs").delete().in("entity_id", ours)
        await svc().from("meeting_requests").delete().in("id", ours)
    }
    const series = [...seriesIds]
    seriesIds.clear()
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

describe("this meeting only", () => {
    it("edits a waiting date alone: it stays in the series, marked as changed, the others untouched", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue })
        const { data, error } = await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })
        expect(error).toBeNull()
        expect(data.action).toBe("EDITED")
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.series_changed)).toEqual([false, false, true, false, false])
        expect(saved.map((r) => r.series_id)).toEqual(Array(5).fill(s.series_id))
        expect(saved.map((r) => r.status)).toEqual(Array(5).fill("PENDING_HR"))
        expect(saved[2].purpose).toBe(`${MARKER} edited alone`)
        expect(saved.filter((r) => r.purpose !== `${MARKER} series` && r.id !== s.ids[2])).toHaveLength(0)
        expect(await anchorOf(s.ids)).toBe(s.anchor_id)
    })

    it("cancels a waiting date alone and leaves the series' other dates", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue })
        expect((await rpc("ordinary", "cancel_meeting_request", { p_request_id: s.ids[3], p_reason: "Holiday" })).error).toBeNull()
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR", "CANCELLED", "PENDING_HR"])
        expect(saved.map((r) => r.series_changed)).toEqual([false, false, false, true, false])
        // The date's Venue is free again.
        const { data: held } = await rpc("ordinary", "activity_booked_dates", { p_items: [{ ...day(3), venue_id: venue }] })
        expect(held).toHaveLength(0)
    })

    it("keeps a date of a series to one day", async () => {
        const s = await fileSeries("head", { p_activity_type: "OPERATIONS_TASK", p_meeting_type: null })
        const { error } = await rpc("head", "edit_meeting_request", {
            p_request_id: s.ids[1],
            p_venue_id: null,
            p_starts_at: day(1).starts_at,
            p_ends_at: day(1).ends_at,
            p_facilitator_id: ids.head,
            p_purpose: `${MARKER} two days`,
            p_activity_type: "OPERATIONS_TASK",
            p_days: [day(1), day(2)],
        })
        expect(error?.message).toMatch(/is one day/)
        expect((await rows([s.ids[1]]))[0].series_changed).toBe(false)
    })
})

describe("the anchor follows the dates that wait (the current path)", () => {
    it("moves to the next waiting date when the anchor is cancelled, so HR can still answer", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await rpc("ordinary", "cancel_meeting_request", { p_request_id: s.anchor_id, p_reason: "Moved" })).error).toBeNull()
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(["CANCELLED", "PENDING_HR", "PENDING_HR"])
        expect(saved.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([s.ids[1]])
        const { data, error } = await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "APPROVE" })
        expect(error).toBeNull()
        expect(data.series_dates).toBe(2)
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["CANCELLED", "APPROVED", "APPROVED"])
    })

    it("makes an approved date that is edited back to HR the anchor, and HR answers it once", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        await approve(s.anchor_id)
        const { data, error } = await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })
        expect(error).toBeNull()
        expect(data.to_status).toBe("PENDING_HR")
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "PENDING_HR"])
        expect(saved.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([s.ids[2]])
        expect((await rpc("ordinary", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "APPROVE" })).error?.code).toBe("42501")
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "APPROVE" })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
    })

    it("sends several approved dates back as ONE item; each date changed on its own gets its own answer (#1662)", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        await approve(s.anchor_id)
        expect((await editOne("ordinary", s.ids[3], day(3, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })).error).toBeNull()
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "PENDING_HR", "PENDING_HR"])
        expect(saved.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([s.ids[3]])
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "RETURN", p_note: "Check the room" })).error).toBeNull()
        // The anchor's answer does not reach the other changed date: it becomes the anchor, HR's next item.
        const after = await rows(s.ids)
        expect(after.map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "PENDING_HR", "RETURNED"])
        expect(after.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([s.ids[2]])
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "RETURN", p_note: "Check the room" })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "RETURNED", "RETURNED"])
    })

    it("answers the dates not changed on their own and leaves a changed one waiting as the next item (#1662)", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        expect(s.anchor_id).toBe(s.ids[0])
        expect((await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })).error).toBeNull()
        const { data, error } = await rpc("hr", "decide_meeting_request", { p_request_id: s.anchor_id, p_decision: "APPROVE" })
        expect(error).toBeNull()
        expect(data.series_dates).toBe(3)
        const after = await rows(s.ids)
        expect(after.map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "PENDING_HR", "APPROVED"])
        expect(after.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([s.ids[2]])
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "APPROVE" })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(Array(4).fill("APPROVED"))
    })
})

describe("the anchor follows the dates that wait (the approval engine, Live)", () => {
    beforeAll(async () => {
        await setMode("activity", "live")
    })
    afterAll(async () => {
        await setMode("activity", "off")
    })

    const approvalsOf = async (idList) => (await svc().from("approvals").select("id, record_id, state, round").eq("type_key", "activity").in("record_id", idList)).data
    const waitingFor = async (who, id) => ((await rpc(who, "approval_waiting_for_me", { p_type: "activity" })).data ?? []).some((r) => r.record_id === id)
    const answer = (who, id, a, reason = null) => rpc(who, "approval_answer", { p_type: "activity", p_record: id, p_step: "hr", p_answer: a, p_reason: reason })

    it("moves the ONE waiting Approval to the next date when the anchor is cancelled", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await rpc("ordinary", "cancel_meeting_request", { p_request_id: s.anchor_id, p_reason: "Moved" })).error).toBeNull()
        const waiting = (await approvalsOf(s.ids)).filter((a) => a.state === "waiting")
        expect(waiting.map((a) => a.record_id)).toEqual([s.ids[1]])
        expect(await waitingFor("hr", s.ids[1])).toBe(true)
        expect(await waitingFor("hr", s.anchor_id)).toBe(false)
        expect((await answer("hr", s.ids[1], "approved")).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["CANCELLED", "APPROVED", "APPROVED"])
    })

    it("opens a new Approval on the date an approved series sends back to HR", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await answer("hr", s.anchor_id, "approved")).error).toBeNull()
        expect((await editOne("ordinary", s.ids[1], day(1, 11, 12), { p_venue_id: venue })).error).toBeNull()
        const waiting = (await approvalsOf(s.ids)).filter((a) => a.state === "waiting")
        expect(waiting.map((a) => [a.record_id, a.round])).toEqual([[s.ids[1], 1]])
        expect(await anchorOf(s.ids)).toBe(s.ids[1])
        expect(await waitingFor("hr", s.ids[1])).toBe(true)
        expect((await answer("hr", s.ids[1], "approved")).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
    })

    it("leaves a date changed on its own out of the anchor's answer and opens its own Approval (#1662)", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await answer("hr", s.anchor_id, "approved")).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "PENDING_HR"])
        expect(await anchorOf(s.ids)).toBe(s.ids[2])
        const waiting = (await approvalsOf(s.ids)).filter((a) => a.state === "waiting")
        expect(waiting.map((a) => a.record_id)).toEqual([s.ids[2]])
        expect((await answer("hr", s.ids[2], "approved")).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
    })

    it("rings HR once when approved dates go back, however many go back", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await answer("hr", s.anchor_id, "approved")).error).toBeNull()
        const rings = async (id) => (await svc().from("notifications").select("recipient_id").eq("reference_id", id).like("type", "%_NEEDED")).data ?? []
        expect((await editOne("ordinary", s.ids[1], day(1, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })).error).toBeNull()
        const first = await rings(s.ids[1])
        expect(first.map((n) => n.recipient_id)).toContain(ids.hr)
        expect(new Set(first.map((n) => n.recipient_id)).size).toBe(first.length)
        // The second date joins the item HR already has: no second bell.
        expect(await rings(s.ids[2])).toHaveLength(0)
    })

    it("opens ONE Approval for the new series after a split, and none is left on the replaced dates", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        expect((await answer("hr", s.anchor_id, "approved")).error).toBeNull()
        const { data, error } = await split("ordinary", s.ids[2], { p_venue_id: venue, p_dates: [day(2, 10, 11), day(3, 10, 11)] })
        expect(error).toBeNull()
        const all = [...s.ids, ...data.ids]
        const waiting = (await approvalsOf(all)).filter((a) => a.state === "waiting")
        expect(waiting.map((a) => a.record_id)).toEqual([data.id])
        expect(await waitingFor("hr", data.id)).toBe(true)
        expect(await waitingFor("hr", data.ids[1])).toBe(false)
        expect((await answer("hr", data.id, "approved")).error).toBeNull()
        expect((await rows(data.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED"])
    })
})

describe("this and the following (change)", () => {
    it("leaves earlier dates untouched and starts a new series at the chosen date", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 5 })
        await approve(s.anchor_id)
        const before = await rows(s.ids.slice(0, 2))
        const { data, error } = await split("ordinary", s.ids[2], { p_venue_id: venue, p_dates: [day(2, 10, 11), day(3, 10, 11), day(4, 10, 11)] })
        expect(error).toBeNull()
        remember(data)
        expect(data).toMatchObject({ action: "EDITED", from_status: "APPROVED", series_dates: 3, replaced: 3 })
        expect(data.series_id).not.toBe(s.series_id)

        // Earlier dates: byte for byte the same, still in the old series, still approved.
        const after = await rows(s.ids.slice(0, 2))
        expect(after).toEqual(before)
        for (const r of after) expect(r).toMatchObject({ series_id: s.series_id, status: "APPROVED", series_changed: false })
        const old = await seriesRow(s.series_id)
        expect(old).toMatchObject({ ends_on: manilaDay(day(1).starts_at), ends_after: null })

        // The chosen date and later ones are cancelled with their history kept, and not marked as changed on their own.
        const replaced = await rows(s.ids.slice(2))
        expect(replaced.map((r) => r.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"])
        expect(replaced.map((r) => r.series_changed)).toEqual([false, false, false])
        expect(replaced.every((r) => r.series_id === s.series_id)).toBe(true)
        for (const id of s.ids.slice(2)) {
            const log = (await events(id)).map((e) => e.action)
            expect(log).toEqual(["FILED", "HR_APPROVED", "CANCELLED"])
        }
        expect(replaced[0].cancel_reason).toMatch(/Replaced when the series was changed/)

        // The new dates are a new series with the new details; an approved date edited under today's rule goes back to HR, as one.
        const fresh = await rows(data.ids)
        expect(fresh.map((r) => r.purpose)).toEqual(Array(3).fill(`${MARKER} series changed`))
        expect(fresh.map((r) => r.series_id)).toEqual(Array(3).fill(data.series_id))
        expect(fresh.map((r) => r.status)).toEqual(Array(3).fill("PENDING_HR"))
        expect(fresh.filter((r) => r.series_anchor).map((r) => r.id)).toEqual([data.id])
        expect(data.to_status).toBe("PENDING_HR")
        expect((await seriesRow(data.series_id)).starts_on).toBe(manilaDay(day(2).starts_at))
        // The old series still has its anchor on a live date.
        expect(await anchorOf(s.ids.slice(0, 2))).toBe(s.anchor_id)
    })

    it("overwrites a later date that was changed on its own", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        await approve(s.anchor_id)
        expect((await editOne("ordinary", s.ids[3], day(3, 14, 15), { p_venue_id: venue })).error).toBeNull()
        const { data, error } = await split("ordinary", s.ids[1], { p_venue_id: venue, p_dates: [day(1), day(2), day(3)] })
        expect(error).toBeNull()
        remember(data)
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "CANCELLED", "CANCELLED", "CANCELLED"])
        expect((await rows(data.ids)).map(iso)).toEqual([day(1), day(2), day(3)].map((d) => d.starts_at))
    })

    it("saves nothing when one new date is booked: the clash names the date and every replaced date stays", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        await approve(s.anchor_id)
        const held = await svc()
            .from("meeting_requests")
            .insert({ applicant_id: ids.head, venue_id: venue, starts_at: day(3, 13, 14).starts_at, ends_at: day(3, 13, 14).ends_at, facilitator_id: ids.head, purpose: `${MARKER} holder`, status: "APPROVED" })
            .select("id")
            .single()
        requestIds.add(held.data.id)
        const { data, error } = await split("ordinary", s.ids[1], { p_venue_id: venue, p_dates: [day(1, 13, 14), day(2, 13, 14), day(3, 13, 14)] })
        expect(data).toBeNull()
        expect(error?.code).toBe("23P01")
        expect(error.message).toMatch(/Nothing was filed/)
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED", "APPROVED"])
        expect((await events(s.ids[1])).map((e) => e.action)).toEqual(["FILED", "HR_APPROVED"])
        expect(await seriesRow(s.series_id)).toMatchObject({ ends_after: 4, ends_on: null })
        const { data: others } = await svc().from("meeting_requests").select("id").eq("venue_id", venue).like("purpose", `${MARKER} series changed%`)
        expect(others).toHaveLength(0)
    })

    it("lets the new dates take the Venue and the time the replaced dates held", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        const { data, error } = await split("ordinary", s.ids[1], { p_venue_id: venue, p_dates: [day(1), day(2)] })
        expect(error).toBeNull()
        remember(data)
        expect((await rows(data.ids)).map((r) => r.venue_id)).toEqual([venue, venue])
    })

    it("files one date left as a single Activity, not a series", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        const { data, error } = await split("ordinary", s.ids[1], { p_venue_id: venue, p_dates: [day(1, 10, 11)] })
        expect(error).toBeNull()
        remember(data)
        expect(data).toMatchObject({ series_dates: 1, series_id: null })
        const [one] = await rows([data.id])
        expect(one).toMatchObject({ series_id: null, series_anchor: false, status: "PENDING_HR" })
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "CANCELLED", "CANCELLED"])
        // The old series' first date is still the anchor HR sees.
        expect(await anchorOf(s.ids)).toBe(s.anchor_id)
    })

    it("approves the new dates at once when the type needs no HR", async () => {
        const s = await fileSeries("head", { p_activity_type: "OPERATIONS_TASK", p_meeting_type: null, count: 3 })
        const { data, error } = await split("head", s.ids[1], { p_activity_type: "OPERATIONS_TASK", p_meeting_type: null, p_dates: [day(1, 10, 11), day(2, 10, 11)] })
        expect(error).toBeNull()
        remember(data)
        expect(data.to_status).toBe("APPROVED")
        expect((await rows(data.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED"])
    })

    it("replaces the whole series when the first date is chosen", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        const { data, error } = await split("ordinary", s.ids[0], { p_venue_id: venue, p_dates: [day(0, 10, 11), day(1, 10, 11)] })
        expect(error).toBeNull()
        remember(data)
        // Nothing earlier is left: the old series keeps its cancelled dates, and the new one holds the anchor.
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"])
        expect(await anchorOf(data.ids)).toBe(data.id)
        expect((await seriesRow(s.series_id)).ends_on).toBe(manilaDay(day(0).starts_at))
    })

    it("hands the old series' anchor to an earlier date that waits for HR", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        await approve(s.anchor_id)
        expect((await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await editOne("ordinary", s.ids[1], day(1, 11, 12), { p_venue_id: venue })).error).toBeNull()
        // ids[2] is the anchor (the first date sent back); ids[1], an earlier date, waits too.
        expect(await anchorOf(s.ids)).toBe(s.ids[2])
        const { data, error } = await split("ordinary", s.ids[2], { p_venue_id: venue, p_dates: [day(2, 12, 13), day(3, 12, 13)] })
        expect(error).toBeNull()
        remember(data)
        expect(await anchorOf(s.ids)).toBe(s.ids[1])
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "PENDING_HR", "CANCELLED", "CANCELLED"])
        // HR can still answer the earlier date, and the new series on its own.
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[1], p_decision: "APPROVE" })).error).toBeNull()
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: data.id, p_decision: "APPROVE" })).error).toBeNull()
        expect((await rows(data.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED"])
    })

    it("refuses anyone but the filer, a date before the chosen day, and a date that is not in a series", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await split("hr", s.ids[1], { p_venue_id: venue, p_dates: [day(1), day(2)] })).error?.code).toBe("42501")
        const early = await split("ordinary", s.ids[1], { p_venue_id: venue, p_dates: [day(0, 10, 11), day(2)] })
        expect(early.error?.message).toMatch(/Earlier dates are never touched/)
        const { data: single } = await svc()
            .from("meeting_requests")
            .insert({ applicant_id: ids.ordinary, venue_id: venue, starts_at: day(20).starts_at, ends_at: day(20).ends_at, facilitator_id: ids.head, purpose: `${MARKER} single`, status: "APPROVED" })
            .select("id")
            .single()
        requestIds.add(single.id)
        expect((await split("ordinary", single.id, { p_venue_id: venue, p_dates: [day(20), day(21)] })).error?.message).toMatch(/not part of a repeating series/)
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
    })

    it("tells the app what it needs for one notice per person, whatever the number of dates", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4, p_participant_ids: [ids.hr] })
        await approve(s.anchor_id)
        const { data, error } = await split("ordinary", s.ids[1], { p_venue_id: venue, p_facilitator_id: ids.hr, p_participant_ids: [ids.head], p_dates: [day(1, 10, 11), day(2, 10, 11), day(3, 10, 11)] })
        expect(error).toBeNull()
        remember(data)
        expect(data).toMatchObject({ old_facilitator_id: ids.head, facilitator_id: ids.hr, series_dates: 3 })
        expect(data.old_participant_ids).toEqual([ids.hr])
        expect(data.participant_ids).toEqual([ids.head])
        expect(Object.keys(data.changed_fields)).toEqual(expect.arrayContaining(["facilitator_id", "purpose", "participant_ids"]))
    })
})

describe("this and the following (cancel)", () => {
    it("names the people of the later approved dates, even when the chosen date itself was not approved", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4, p_participant_ids: [ids.hr] })
        await approve(s.anchor_id)
        expect((await editOne("ordinary", s.ids[1], day(1, 11, 12), { p_venue_id: venue, p_participant_ids: [ids.hr] })).error).toBeNull()
        const { data, error } = await rpc("ordinary", "cancel_activity_series_from", { p_request_id: s.ids[1], p_reason: "Project over" })
        expect(error).toBeNull()
        expect(data).toMatchObject({ from_status: "PENDING_HR", approved_dates: 2 })
        expect([...data.approved_people].sort()).toEqual([ids.head, ids.hr].sort())
    })

    it("cancels the chosen date and the later ones in one call, and leaves earlier dates", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 5 })
        await approve(s.anchor_id)
        const before = await rows(s.ids.slice(0, 2))
        const { data, error } = await rpc("ordinary", "cancel_activity_series_from", { p_request_id: s.ids[2], p_reason: "Project over" })
        expect(error).toBeNull()
        expect(data).toMatchObject({ id: s.ids[2], action: "CANCELLED", from_status: "APPROVED", to_status: "CANCELLED", series_dates: 3 })
        expect(await rows(s.ids.slice(0, 2))).toEqual(before)
        const cancelled = await rows(s.ids.slice(2))
        expect(cancelled.map((r) => r.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"])
        expect(cancelled.every((r) => r.cancel_reason === "Project over" && r.series_changed === false)).toBe(true)
        for (const id of s.ids.slice(2)) expect((await events(id)).at(-1)).toMatchObject({ action: "CANCELLED", from_status: "APPROVED" })
        expect(await seriesRow(s.series_id)).toMatchObject({ ends_on: manilaDay(day(1).starts_at), ends_after: null })
    })

    it("leaves a later date that was already cancelled on its own as it is", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        expect((await rpc("ordinary", "cancel_meeting_request", { p_request_id: s.ids[3], p_reason: "Holiday" })).error).toBeNull()
        const { data, error } = await rpc("ordinary", "cancel_activity_series_from", { p_request_id: s.ids[1] })
        expect(error).toBeNull()
        expect(data.series_dates).toBe(2)
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(["PENDING_HR", "CANCELLED", "CANCELLED", "CANCELLED"])
        // The one cancelled on its own keeps its own reason and mark.
        expect(saved[3]).toMatchObject({ cancel_reason: "Holiday", series_changed: true })
    })

    it("cancels nothing when HR gives no reason, and everything when it does", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        await approve(s.anchor_id)
        const noReason = await rpc("hr", "cancel_activity_series_from", { p_request_id: s.ids[1] })
        expect(noReason.error?.code).toBe("22023")
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
        const { data, error } = await rpc("hr", "cancel_activity_series_from", { p_request_id: s.ids[1], p_reason: "Room closed" })
        expect(error).toBeNull()
        expect(data).toMatchObject({ action: "HR_CANCELLED", series_dates: 2 })
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "CANCELLED", "CANCELLED"])
    })

    it("cancels the whole series when the first date is chosen, and leaves nothing for HR to answer", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 4 })
        const { error } = await rpc("ordinary", "cancel_activity_series_from", { p_request_id: s.ids[0] })
        expect(error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(Array(4).fill("CANCELLED"))
        expect(await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[0], p_decision: "APPROVE" })).toMatchObject({ error: expect.anything() })
    })

    it("refuses someone who is neither the filer nor HR", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await rpc("head", "cancel_activity_series_from", { p_request_id: s.ids[1], p_reason: "No" })).error?.code).toBe("42501")
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
    })
})

describe("Send again on a returned series, in one call", () => {
    const returned = async (over = {}) => {
        const venue = over.venue ?? (await newVenue())
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.anchor_id, p_decision: "RETURN", p_note: "Fix it" })).error).toBeNull()
        return { ...s, venue }
    }
    const resend = (requestId, over = {}) =>
        rpc("ordinary", "resend_activity_series", {
            p_request_id: requestId,
            p_venue_id: over.venue,
            p_starts_at: over.starts_at,
            p_ends_at: over.ends_at,
            p_facilitator_id: ids.head,
            p_purpose: `${MARKER} fixed`,
            p_meeting_type: "ONSITE",
            p_participant_ids: [],
            p_activity_type: "MEETING",
        })

    it("fixes every returned date, keeps each day, and sends the series back to HR as one", async () => {
        const s = await returned()
        const when = day(1, 10, 11)
        const { data, error } = await resend(s.ids[1], { venue: s.venue, ...when })
        expect(error).toBeNull()
        expect(data).toMatchObject({ action: "RESENT", to_status: "PENDING_HR", series_dates: 3, edited_dates: 3 })
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(Array(3).fill("PENDING_HR"))
        expect(saved.map((r) => r.purpose)).toEqual(Array(3).fill(`${MARKER} fixed`))
        // Each date keeps its own day and takes the new time.
        expect(saved.map(iso)).toEqual([day(0, 10, 11), day(1, 10, 11), day(2, 10, 11)].map((d) => d.starts_at))
        // One anchor, and the dates are not "changed on their own": the whole series was fixed.
        expect(saved.filter((r) => r.series_anchor)).toHaveLength(1)
        expect(saved.every((r) => r.series_changed === false)).toBe(true)
    })

    it("keeps a date's own Venue unless the form changed the Venue, and moves every date when it did", async () => {
        const a = await newVenue()
        const b = await newVenue()
        const c = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: a, p_dates: [day(0), { ...day(1), venue_id: b }, day(2)] })
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.anchor_id, p_decision: "RETURN", p_note: "Fix it" })).error).toBeNull()
        expect((await resend(s.ids[0], { venue: a, ...day(0, 10, 11) })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.venue_id)).toEqual([a, b, a])
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.anchor_id, p_decision: "RETURN", p_note: "Again" })).error).toBeNull()
        expect((await resend(s.ids[0], { venue: c, ...day(0, 10, 11) })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.venue_id)).toEqual([c, c, c])
    })

    it("changes nothing when one date is booked at the new time, and names that date", async () => {
        const s = await returned()
        const held = await svc()
            .from("meeting_requests")
            .insert({ applicant_id: ids.head, venue_id: s.venue, starts_at: day(2, 10, 11).starts_at, ends_at: day(2, 10, 11).ends_at, facilitator_id: ids.head, purpose: `${MARKER} holder`, status: "APPROVED" })
            .select("id")
            .single()
        requestIds.add(held.data.id)
        const { data, error } = await resend(s.ids[0], { venue: s.venue, ...day(0, 10, 11) })
        expect(data).toBeNull()
        expect(error?.code).toBe("23P01")
        const saved = await rows(s.ids)
        expect(saved.map((r) => r.status)).toEqual(Array(3).fill("RETURNED"))
        expect(saved.map((r) => r.purpose)).toEqual(Array(3).fill(`${MARKER} series`))
    })

    it("sends the series again after its first date has started: the anchor moves to a date that can go", async () => {
        const s = await returned()
        await startNow(s.ids[0])
        expect(await anchorOf(s.ids)).toBe(s.ids[0])
        const { data, error } = await resend(s.ids[1], { venue: s.venue, ...day(1, 10, 11) })
        expect(error).toBeNull()
        expect(data).toMatchObject({ action: "RESENT", to_status: "PENDING_HR" })
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["RETURNED", "PENDING_HR", "PENDING_HR"])
        expect(await anchorOf(s.ids)).toBe(s.ids[1])
    })

    it("sends one returned date again after the anchor has started, without the form", async () => {
        const s = await returned()
        await startNow(s.ids[0])
        const { error } = await rpc("ordinary", "resend_meeting_request", { p_request_id: s.ids[2] })
        expect(error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["RETURNED", "PENDING_HR", "PENDING_HR"])
    })

    it("sends the returned dates for real when another date already waits for HR", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        await approve(s.anchor_id)
        expect((await editOne("ordinary", s.ids[1], day(1, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await editOne("ordinary", s.ids[2], day(2, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[1], p_decision: "RETURN", p_note: "Fix it" })).error).toBeNull()
        // #1662: the third date was changed on its own, so it waits for its own answer, and HR returns it too.
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "RETURNED", "PENDING_HR"])
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "RETURN", p_note: "Fix it" })).error).toBeNull()
        // The first date goes back to HR on its own: it takes the anchor, and the other two stay returned.
        expect((await editOne("ordinary", s.ids[0], day(0, 11, 12), { p_venue_id: venue })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "RETURNED", "RETURNED"])
        expect(await anchorOf(s.ids)).toBe(s.ids[0])

        const { data, error } = await resend(s.ids[1], { venue, ...day(1, 10, 11) })
        expect(error).toBeNull()
        expect(data).toMatchObject({ action: "RESENT", to_status: "PENDING_HR", id: s.ids[0] })
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["PENDING_HR", "PENDING_HR", "PENDING_HR"])
        expect(await anchorOf(s.ids)).toBe(s.ids[0])
        expect((await events(s.ids[2])).map((e) => e.action)).toContain("RESENT")
        // HR has ONE item at a time. The two returned dates were each changed on their own (#1662), so each waits for
        // its own answer after the anchor's, and takes the anchor in turn.
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[0], p_decision: "APPROVE" })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "PENDING_HR", "PENDING_HR"])
        expect(await anchorOf(s.ids)).toBe(s.ids[1])
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[1], p_decision: "APPROVE" })).error).toBeNull()
        expect((await rpc("hr", "decide_meeting_request", { p_request_id: s.ids[2], p_decision: "APPROVE" })).error).toBeNull()
        expect((await rows(s.ids)).map((r) => r.status)).toEqual(["APPROVED", "APPROVED", "APPROVED"])
    })

    it("refuses a date that is not returned, and anyone but the filer", async () => {
        const venue = await newVenue()
        const s = await fileSeries("ordinary", { p_venue_id: venue, count: 3 })
        expect((await resend(s.ids[0], { venue, ...day(0) })).error?.message).toMatch(/Only a returned Activity/)
        expect((await rpc("hr", "resend_activity_series", { p_request_id: s.ids[0], p_venue_id: venue, p_starts_at: day(0).starts_at, p_ends_at: day(0).ends_at, p_facilitator_id: ids.head, p_purpose: "x" })).error?.code).toBe("42501")
    })

    it("sends the filer's fix to HR as ONE Approval when Live", async () => {
        await setMode("activity", "live")
        try {
            const s = await returned()
            expect((await resend(s.ids[2], { venue: s.venue, ...day(2, 10, 11) })).error).toBeNull()
            const { data } = await svc().from("approvals").select("record_id, state, round").eq("type_key", "activity").in("record_id", s.ids)
            expect(data.filter((a) => a.state === "waiting")).toEqual([{ record_id: s.anchor_id, state: "waiting", round: 2 }])
        } finally {
            await setMode("activity", "off")
        }
    })
})
