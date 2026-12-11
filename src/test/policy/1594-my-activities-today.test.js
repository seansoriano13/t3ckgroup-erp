/**
 * The Activity banner's one read (#1594, spec #1584): my_activities_today().
 *
 *   returns the caller's own approved Activities with a day today (Manila): filed, led or listed
 *   never someone else's, never pending, returned, declined or cancelled, never a Group Task Activity
 *   never a day on another date
 *   returns the day's own times, the meeting link and the purpose
 *   a signed-out caller gets nothing and cannot call it
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient } from "./support/stack.js"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { MARKER, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
const HOUR = 3_600_000
const created = []
const tasks = []

// Manila midnight of today, and of tomorrow.
const manilaMidnight = (plusDays = 0) => {
    const t = new Date(Date.now() + 8 * HOUR)
    return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + plusDays) - 8 * HOUR
}

/**
 * Seeds an Activity filed by `applicant`, led by `lead`, with `participants`. The day row guard
 * refuses a day in the past, so the Activity is filed for tomorrow and its day is moved to
 * `dayOffset` days from today afterwards (0 = today at 00:00 to 00:15 Manila).
 */
const seed = async ({ applicant = ids.ordinary, lead = ids.head, participants = [], status = "APPROVED", dayOffset = 0, over = {} } = {}) => {
    const start = manilaMidnight(1) + 9 * HOUR
    const { data, error } = await svc()
        .from("meeting_requests")
        .insert({
            applicant_id: applicant,
            facilitator_id: lead,
            venue_id: null,
            starts_at: new Date(start).toISOString(),
            ends_at: new Date(start + HOUR).toISOString(),
            purpose: `${MARKER} banner ${created.length}`,
            status,
            activity_type: "ADMIN_TASK",
            meeting_type: null,
            meeting_link: null,
            ...over,
        })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    if (participants.length) {
        const { error: pe } = await svc()
            .from("meeting_request_participants")
            .insert(participants.map((employee_id) => ({ request_id: data.id, employee_id })))
        if (pe) throw new Error(pe.message)
    }
    const day = manilaMidnight(dayOffset)
    const { error: de } = await svc()
        .from("meeting_request_days")
        .update({ starts_at: new Date(day).toISOString(), ends_at: new Date(day + 15 * 60_000).toISOString() })
        .eq("request_id", data.id)
    if (de) throw new Error(de.message)
    return data.id
}

const readAs = async (who) => {
    const { data, error } = await (await clientFor(who)).rpc("my_activities_today")
    if (error) throw new Error(error.message)
    return data.filter((r) => created.includes(r.request_id)).map((r) => r.request_id)
}

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    if (created.length) await svc().from("meeting_requests").delete().in("id", created)
    if (tasks.length) {
        await svc().from("committee_task_members").delete().in("committee_task_id", tasks)
        await svc().from("committee_tasks").delete().in("id", tasks)
    }
})

describe("my_activities_today", () => {
    it("returns an approved Activity today to its filer, its Lead and a Participant, and to no one else", async () => {
        const id = await seed({ applicant: ids.ordinary, lead: ids.head, participants: [ids.outsider] })
        expect(await readAs("ordinary")).toContain(id)
        expect(await readAs("head")).toContain(id)
        expect(await readAs("outsider")).toContain(id)
        expect(await readAs("dealOwner")).not.toContain(id)
        expect(await readAs("hr")).not.toContain(id)
        expect(await readAs("superAdmin")).not.toContain(id)
    })

    it("returns the day's own times, link and purpose", async () => {
        const id = await seed({ over: { activity_type: "MEETING", meeting_type: "ONLINE", meeting_link: "https://meet.example.com/abc" } })
        const { data } = await (await clientFor("ordinary")).rpc("my_activities_today")
        const row = data.find((r) => r.request_id === id)
        expect(row).toMatchObject({ activity_type: "MEETING", meeting_link: "https://meet.example.com/abc" })
        expect(row.purpose).toContain(MARKER)
        expect(new Date(row.starts_at).getTime()).toBe(manilaMidnight(0))
        expect(new Date(row.ends_at).getTime()).toBe(manilaMidnight(0) + 15 * 60_000)
    })

    it("leaves out pending, returned, declined and cancelled Activities", async () => {
        const open = {}
        for (const status of ["PENDING_HR", "RETURNED", "DECLINED", "CANCELLED"]) {
            open[status] = await seed({ status })
        }
        const seen = await readAs("ordinary")
        for (const status of Object.keys(open)) expect(seen, status).not.toContain(open[status])
    })

    it("leaves out a Group Task Activity", async () => {
        const { taskId } = await makeGroupTask({ createdBy: ids.head, memberId: ids.ordinary })
        tasks.push(taskId)
        const id = await seed({ over: { activity_type: "GROUP_TASK", group_task_id: taskId } })
        expect(await readAs("ordinary")).not.toContain(id)
        expect(await readAs("head")).not.toContain(id)
    })

    it("leaves out a day on another date", async () => {
        const tomorrow = await seed({ dayOffset: 1 })
        const yesterday = await seed({ dayOffset: -1 })
        const seen = await readAs("ordinary")
        expect(seen).not.toContain(tomorrow)
        expect(seen).not.toContain(yesterday)
    })

    it("returns one row for each of today's days of a long Activity, and not its other days", async () => {
        const id = await seed({ dayOffset: 0 })
        const later = manilaMidnight(2) + 9 * HOUR
        const { error } = await svc()
            .from("meeting_request_days")
            .insert({ request_id: id, starts_at: new Date(later).toISOString(), ends_at: new Date(later + HOUR).toISOString() })
        if (error) throw new Error(error.message)
        const { data } = await (await clientFor("ordinary")).rpc("my_activities_today")
        expect(data.filter((r) => r.request_id === id)).toHaveLength(1)
    })

    it("returns nothing to a signed-out caller, who cannot call it", async () => {
        const anon = createClient(API_URL, ANON_KEY)
        const { data, error } = await anon.rpc("my_activities_today")
        expect(data ?? []).toHaveLength(0)
        expect(error).not.toBeNull()
    })
})
