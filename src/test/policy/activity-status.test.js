/**
 * An Activity's Status (grilled 2026-12-17, CONTEXT.md Status): how it went, in the team's own words.
 *
 *   set_activity_status   the filer, the Lead, a Participant, HR or a Super Admin; nobody else
 *                         never on a declined or cancelled Activity; never one of the Approval's words
 *                         a word used before keeps its first casing; blank clears it (and its note)
 *                         each change: a history line (old -> new), an Activity Log line, and a notice to the
 *                         filer, Lead and Participants minus whoever made it
 *   set_activity_status_word_hidden   HR or a Super Admin only; the Activity keeps its Status
 *   activity_status_words  read by everyone, written by no one directly
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { ahead } from "./support/dates.js"

const svc = () => serviceClient()
const created = []
let slot = 0
const word = (text) => `${MARKER} ${text}`

const iso = (n) => new Date(Date.UTC(...ahead(45), 1, 0, 0) + n * 15 * 60_000).toISOString()

// An Operations Task (no Venue, so nothing clashes) filed by `ordinary`, led by `head`, with `outsider` on it.
const seed = async (status = "APPROVED") => {
    slot += 1
    const { data, error } = await svc()
        .from("meeting_requests")
        .insert({
            applicant_id: ids.ordinary,
            starts_at: iso(slot * 4),
            ends_at: iso(slot * 4 + 1),
            facilitator_id: ids.head,
            purpose: `${MARKER} delivery`,
            activity_type: "OPERATIONS_TASK",
            meeting_type: null,
            status,
        })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    const p = await svc().from("meeting_request_participants").insert({ request_id: data.id, employee_id: ids.outsider })
    if (p.error) throw new Error(p.error.message)
    return data.id
}

const row = async (id) => (await svc().from("meeting_requests").select("*").eq("id", id).single()).data
const set = async (who, id, status, note = null) =>
    (await clientFor(who)).rpc("set_activity_status", { p_request_id: id, p_status: status, p_note: note })
const statusEvents = async (id) =>
    (await svc().from("meeting_request_events").select("*").eq("request_id", id).in("action", ["STATUS_SET", "STATUS_CLEARED"]).order("created_at")).data
const notices = async (id) =>
    (await svc().from("notifications").select("recipient_id, sender_id, title").eq("reference_id", id).eq("type", "ACTIVITY_STATUS")).data

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    if (created.length) {
        await svc().from("notifications").delete().in("reference_id", created)
        await svc().from("meeting_requests").delete().in("id", created)
    }
    await svc().from("activity_status_words").delete().like("word", `${MARKER}%`)
})

describe("set_activity_status", () => {
    it("lets the filer set it, keeps the history line, and tells the Lead and Participants", async () => {
        const id = await seed()
        const { data, error } = await set("ordinary", id, word("Delivered"), "DR 1234")
        expect(error).toBeNull()
        expect(data).toMatchObject({ changed: true, told: 2, activity_status: word("Delivered") })
        expect(await row(id)).toMatchObject({
            status: "APPROVED",
            activity_status: word("Delivered"),
            activity_status_note: "DR 1234",
            activity_status_by: ids.ordinary,
        })
        const [event] = await statusEvents(id)
        expect(event).toMatchObject({ action: "STATUS_SET", actor_id: ids.ordinary, from_status: "APPROVED", to_status: "APPROVED" })
        expect(event.changed_fields.activity_status).toEqual({ from: null, to: word("Delivered") })
        expect((await notices(id)).map((n) => n.recipient_id).sort()).toEqual([ids.head, ids.outsider].sort())
        const log = (await svc().from("system_audit_logs").select("content").eq("entity_id", id).eq("entity_type", "MEETING_REQUEST")).data
        expect(log.some((l) => l.content.includes(`to “${word("Delivered")}”`))).toBe(true)
    })

    it("lets the Lead, a Participant and HR change it, and nobody else", async () => {
        const id = await seed()
        expect((await set("head", id, word("In transit"))).error).toBeNull()
        expect((await set("outsider", id, word("Delivered"))).error).toBeNull()
        expect((await set("hr", id, word("Done"))).error).toBeNull()
        const { error } = await set("dealOwner", id, word("Nope"))
        expect(error?.message).toMatch(/Only the person who filed this Activity, its Lead, its Participants, HR or a Super Admin/)
        expect((await row(id)).activity_status).toBe(word("Done"))
        const events = await statusEvents(id)
        expect(events.map((e) => e.changed_fields.activity_status)).toEqual([
            { from: null, to: word("In transit") },
            { from: word("In transit"), to: word("Delivered") },
            { from: word("Delivered"), to: word("Done") },
        ])
    })

    it("refuses the Approval's words and says to cancel instead", async () => {
        const id = await seed()
        for (const w of ["Cancelled", "approved", "PENDING", "Declined"]) {
            const { error } = await set("ordinary", id, w)
            expect(error?.message).toMatch(/is the Activity’s approval, not a Status. If it did not happen, cancel the Activity instead./)
        }
        expect((await row(id)).activity_status).toBeNull()
    })

    it("gives a declined or cancelled Activity no Status", async () => {
        for (const status of ["CANCELLED", "DECLINED"]) {
            const id = await seed(status)
            const { error } = await set("ordinary", id, word("Delivered"))
            expect(error?.message).toMatch(/did not happen, so it has no Status/)
        }
    })

    it("sets a Status on an Activity still waiting on HR", async () => {
        const id = await seed("PENDING_HR")
        expect((await set("ordinary", id, word("Ready for shipment"))).error).toBeNull()
        expect(await row(id)).toMatchObject({ status: "PENDING_HR", activity_status: word("Ready for shipment") })
    })

    it("reuses a word's first casing and counts each use once", async () => {
        const a = await seed()
        const b = await seed()
        await set("ordinary", a, word("Collected Already"))
        const { data } = await set("ordinary", b, `  ${word("collected   already")} `)
        expect(data.activity_status).toBe(word("Collected Already"))
        const words = (await svc().from("activity_status_words").select("word, uses").ilike("word", word("collected already"))).data
        expect(words).toEqual([{ word: word("Collected Already"), uses: 2 }])
        // Saving the same word again changes nothing and tells no one.
        const again = await set("ordinary", b, word("Collected Already"))
        expect(again.data).toMatchObject({ changed: false, told: 0 })
    })

    it("clears the Status and its note when blank, and logs it", async () => {
        const id = await seed()
        await set("ordinary", id, word("Delivered"), "DR 9")
        const { error } = await set("ordinary", id, "  ")
        expect(error).toBeNull()
        expect(await row(id)).toMatchObject({ activity_status: null, activity_status_note: null, activity_status_by: null })
        expect((await statusEvents(id)).at(-1)).toMatchObject({ action: "STATUS_CLEARED" })
    })

    it("does not let anyone write the table or the Status column directly", async () => {
        const id = await seed()
        const client = await clientFor("ordinary")
        const insert = await client.from("activity_status_words").insert({ word: word("Sneaky") })
        expect(insert.error).not.toBeNull()
        await client.from("meeting_requests").update({ activity_status: word("Sneaky") }).eq("id", id)
        expect((await row(id)).activity_status).toBeNull()
    })
})

describe("set_activity_status_word_hidden", () => {
    it("lets HR hide a typo from the list; the Activity keeps it", async () => {
        const id = await seed()
        await set("ordinary", id, word("Deliverd"))
        const typo = (await svc().from("activity_status_words").select("id").eq("word", word("Deliverd")).single()).data
        const refused = await (await clientFor("ordinary")).rpc("set_activity_status_word_hidden", { p_word_id: typo.id, p_hidden: true })
        expect(refused.error?.message).toMatch(/Only HR or a Super Admin/)
        const { error } = await (await clientFor("hr")).rpc("set_activity_status_word_hidden", { p_word_id: typo.id, p_hidden: true })
        expect(error).toBeNull()
        expect((await svc().from("activity_status_words").select("hidden, hidden_by").eq("id", typo.id).single()).data).toEqual({
            hidden: true,
            hidden_by: ids.hr,
        })
        expect((await row(id)).activity_status).toBe(word("Deliverd"))
    })
})
