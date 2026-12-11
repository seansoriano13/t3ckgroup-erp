/**
 * Repeating Activities (#1597, spec #1584): the booked dates of a series, read before sending.
 *
 *   activity_booked_dates answers for every date in ONE call, naming the Activity that holds each booked one
 *   it checks the Venue each date would use, so another Venue for one date is checked too
 *   it leaves out one series' own dates (for #1602)
 *   a per-date Venue is saved, and the database rule still refuses a date booked after the check
 * 20270106130000_1597_booked_dates.sql
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { ahead } from "./support/dates.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const HOUR = 3_600_000

const seriesIds = []
const requestIds = []
const venues = []
let block = 0

// Manila 09:00 to 10:00 on a day counted from a stretch no other file uses.
const day = (n) => {
    const base = Date.UTC(...ahead(300 + n), 0, 0, 0) - 8 * HOUR
    return { starts_at: new Date(base + 9 * HOUR).toISOString(), ends_at: new Date(base + 10 * HOUR).toISOString() }
}
const nextBlock = () => (block += 5)

const newVenue = async () => {
    const { data, error } = await svc()
        .from("calendar_venues")
        .insert({ name: `${MARKER} booked room ${venues.length}`, active: true, sort_order: 99 })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    venues.push(data.id)
    return data.id
}

const hold = async (venue, when, purpose) => {
    const { data, error } = await svc()
        .from("meeting_requests")
        .insert({ applicant_id: ids.head, venue_id: venue, starts_at: when.starts_at, ends_at: when.ends_at, facilitator_id: ids.head, purpose: `${MARKER} ${purpose}`, status: "APPROVED" })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    requestIds.push(data.id)
    return data.id
}

const fileSeries = async (who, dates, venue) => {
    const res = await rpc(who, "file_activity_series", {
        p_dates: dates,
        p_unit: "day",
        p_every: 1,
        p_weekdays: [],
        p_ends_on: null,
        p_ends_after: dates.length,
        p_facilitator_id: ids.head,
        p_purpose: `${MARKER} booked series`,
        p_venue_id: venue,
        p_activity_type: "MEETING",
        p_meeting_type: "ONSITE",
        p_participant_ids: [],
    })
    if (res.data) {
        seriesIds.push(res.data.series_id)
        requestIds.push(...res.data.ids)
    }
    return res
}

const cleanUp = async () => {
    const ours = requestIds.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await svc().from("system_audit_logs").delete().in("entity_id", ours)
        await svc().from("meeting_requests").delete().in("id", ours)
    }
    const series = seriesIds.splice(0)
    if (series.length) await svc().from("activity_series").delete().in("id", series)
}

beforeAll(async () => {
    await ensureCastLoaded()
})
afterEach(cleanUp)
afterAll(async () => {
    await cleanUp()
    if (venues.length) await svc().from("calendar_venues").delete().in("id", venues)
})

describe("the booked dates of a series", () => {
    it("names the Activity holding each booked date, for the whole list in one call", async () => {
        const venue = await newVenue()
        const first = nextBlock()
        await hold(venue, day(first + 1), "holder one")
        await hold(venue, day(first + 3), "holder three")
        const items = [0, 1, 2, 3].map((i) => ({ ...day(first + i), venue_id: venue }))
        const { data, error } = await rpc("ordinary", "activity_booked_dates", { p_items: items })
        expect(error).toBeNull()
        expect(data).toHaveLength(2)
        expect(data.map((r) => r.purpose)).toEqual([`${MARKER} holder one`, `${MARKER} holder three`])
        expect(data[0]).toMatchObject({ venue_id: venue, applicant_name: expect.any(String) })
        expect(data.map((r) => r.item_date)).toHaveLength(2)
    })

    it("checks the Venue each date would use, so another Venue for one date is checked too", async () => {
        const a = await newVenue()
        const b = await newVenue()
        const first = nextBlock()
        await hold(a, day(first), "holds A")
        await hold(b, day(first + 1), "holds B")
        const items = [{ ...day(first), venue_id: a }, { ...day(first + 1), venue_id: a }, { ...day(first), venue_id: b }]
        const { data } = await rpc("ordinary", "activity_booked_dates", { p_items: items })
        // A is booked on day 0 only; B on day 1 only, and day 0 at B is free.
        expect(data.map((r) => [r.venue_id, r.purpose])).toEqual([[a, `${MARKER} holds A`]])
        const moved = await rpc("ordinary", "activity_booked_dates", { p_items: [{ ...day(first + 1), venue_id: b }] })
        expect(moved.data.map((r) => r.purpose)).toEqual([`${MARKER} holds B`])
    })

    it("leaves out the dates of the series being changed", async () => {
        const venue = await newVenue()
        const first = nextBlock()
        const filed = await fileSeries("ordinary", [day(first), day(first + 1)], venue)
        expect(filed.error).toBeNull()
        const items = [{ ...day(first), venue_id: venue }, { ...day(first + 1), venue_id: venue }]
        const all = await rpc("ordinary", "activity_booked_dates", { p_items: items })
        expect(all.data).toHaveLength(2)
        const own = await rpc("ordinary", "activity_booked_dates", { p_items: items, p_exclude_series: filed.data.series_id })
        expect(own.data).toHaveLength(0)
    })

    it("asks about nothing without a Venue or a time", async () => {
        const { data, error } = await rpc("ordinary", "activity_booked_dates", { p_items: [{ ...day(nextBlock()), venue_id: null }] })
        expect(error).toBeNull()
        expect(data).toEqual([])
    })
})

describe("a series with a Venue for one date", () => {
    it("files that date with its own Venue, which the database rule checks", async () => {
        const a = await newVenue()
        const b = await newVenue()
        const first = nextBlock()
        const ok = await fileSeries("ordinary", [day(first), { ...day(first + 1), venue_id: b }, day(first + 2)], a)
        expect(ok.error).toBeNull()
        const { data: saved } = await svc().from("meeting_requests").select("venue_id").in("id", ok.data.ids).order("starts_at")
        expect(saved.map((r) => r.venue_id)).toEqual([a, b, a])
    })

    it("saves nothing, and names the date, when it was booked after the check", async () => {
        const a = await newVenue()
        const b = await newVenue()
        const first = nextBlock()
        const dates = [day(first), { ...day(first + 1), venue_id: b }, day(first + 2)]
        const items = dates.map((d) => ({ ...d, venue_id: d.venue_id ?? a }))
        expect((await rpc("ordinary", "activity_booked_dates", { p_items: items })).data).toHaveLength(0)
        // Someone else takes the other Venue for that date between the check and sending.
        await hold(b, day(first + 1), "taken meanwhile")
        const res = await fileSeries("ordinary", dates, a)
        expect(res.data).toBeNull()
        expect(res.error?.code).toBe("23P01")
        expect(res.error.message).toMatch(/taken meanwhile/)
        expect(res.error.message).toMatch(/Nothing was filed/)
        const { data: leftovers } = await svc().from("meeting_requests").select("id").eq("applicant_id", ids.ordinary).like("purpose", `${MARKER} booked series%`)
        expect(leftovers).toHaveLength(0)
    })
})
