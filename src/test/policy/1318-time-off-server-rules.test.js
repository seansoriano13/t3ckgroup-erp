/**
 * #1318: the server, not the screen, decides who may record a Time Off or
 * overtime decision (trigger `time_off_request_guard`, migration
 * 20261230090000). Deciders are HR, leave managers and Super Admins; deciding
 * your own request needs Super Admin. Everyone else files undecided requests,
 * the routed head records only the head decision, and the requester only
 * withdraws.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { engineCaller } from "./support/engineCaller.js"

const svc = () => serviceClient()
const cleanup = []
const REASON = "[policy-tier] #1318"

afterEach(async () => {
    while (cleanup.length) await cleanup.pop()()
})

beforeAll(async () => {
    await ensureCastLoaded()
})

function track(table, id) {
    cleanup.push(() => svc().from(table).delete().eq("id", id))
}

/** Seeds a pending row with the service role, which the guard leaves alone. */
async function seed(table, row) {
    const { data, error } = await svc()
        .from(table)
        .insert({ hours: 2, reason: REASON, status: "PENDING", ...row })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding ${table}: ${error.message}`)
    track(table, data.id)
    return data.id
}

async function read(table, id) {
    const { data, error } = await svc().from(table).select("*").eq("id", id).single()
    if (error) throw new Error(error.message)
    return data
}

/**
 * Since #1529 a person cannot call a decision function (EXECUTE is revoked), and the only way to decide is the
 * Approval, which asks HR at its "hr" step and refuses the applicant. Both doors, for one person.
 */
async function decideBothDoors(who, id, args) {
    const client = await clientFor(who)
    const direct = await client.rpc("decide_overtime_request", { p_request_id: id, ...args })
    const answered = await client.rpc("approval_answer", {
        p_type: "overtime", p_record: id, p_step: "hr", p_answer: "approved", p_reason: null, p_detail: { credit: "offset" },
    })
    return { direct: direct.error, answered: answered.error }
}

describe("#1318 filing", () => {
    it("a request filed as already approved is saved undecided", async () => {
        const client = await clientFor("ordinary")
        const { data, error } = await client
            .from("overtime_requests")
            .insert({
                employee_id: ids.ordinary,
                date: "2026-05-04",
                hours: 4,
                reason: REASON,
                status: "APPROVED_PAID",
                head_status: "APPROVED",
                head_id: ids.subHead,
                approved_hours: 40,
                hr_processed_by: ids.ordinary,
            })
            .select("id")
            .single()
        expect(error).toBeNull()
        track("overtime_requests", data.id)

        const row = await read("overtime_requests", data.id)
        expect(row.status).toBe("PENDING")
        expect(row.head_status).toBe("PENDING")
        expect(row.approved_hours).toBeNull()
        expect(row.hr_processed_by).toBeNull()
    })

    it("a leave filed with no head skips the head step but stays pending for HR", async () => {
        const client = await clientFor("ordinary")
        const { data, error } = await client
            .from("sil_leaves")
            .insert({ employee_id: ids.ordinary, date: "2026-05-05", hours: 8, reason: REASON, status: "APPROVED" })
            .select("id")
            .single()
        expect(error).toBeNull()
        track("sil_leaves", data.id)

        const row = await read("sil_leaves", data.id)
        expect(row.status).toBe("PENDING")
        expect(row.head_status).toBe("APPROVED")
    })

    it("refuses routing a request to yourself", async () => {
        const client = await clientFor("ordinary")
        const { error } = await client
            .from("overtime_requests")
            .insert({ employee_id: ids.ordinary, date: "2026-05-06", hours: 2, reason: REASON, head_id: ids.ordinary })
        expect(error?.message).toMatch(/route your own request to yourself/)
    })

    it("refuses a head who is not a head", async () => {
        const client = await clientFor("ordinary")
        const { error } = await client
            .from("lwop_leaves")
            .insert({ employee_id: ids.ordinary, date: "2026-05-07", hours: 8, reason: REASON, head_id: ids.outsider })
        expect(error?.message).toMatch(/not a head/)
    })
})

describe("#1318 the routed head", () => {
    it("cannot write the head decision directly: it is answered through the engine (#1529)", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.ordinary,
            date: "2026-05-11",
            head_id: ids.subHead,
            head_status: "PENDING",
        })
        const client = await clientFor("subHead")
        const { error } = await client.from("overtime_requests").update({ head_status: "APPROVED" }).eq("id", id)
        expect(error?.code).toBe("AP403")
        expect((await read("overtime_requests", id)).head_status).toBe("PENDING")
    })

    it("cannot set the HR status", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.ordinary,
            date: "2026-05-12",
            head_id: ids.subHead,
            head_status: "APPROVED",
        })
        const client = await clientFor("subHead")
        const { error } = await client.from("overtime_requests").update({ status: "APPROVED_PAID" }).eq("id", id)
        expect(error?.message).toMatch(/only record the head decision/)
        expect((await read("overtime_requests", id)).status).toBe("PENDING")
    })

    it("cannot run HR's decision", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.ordinary,
            date: "2026-05-13",
            head_id: ids.subHead,
            head_status: "APPROVED",
        })
        const { direct, answered } = await decideBothDoors("subHead", id, {
            p_status: "APPROVED_PAID",
            p_approved_hours: 30,
            p_hr_notes: null,
            p_hr_id: ids.subHead,
        })
        expect(direct).not.toBeNull()
        expect(answered?.code).toBe("42501")
        const row = await read("overtime_requests", id)
        expect(row.status).toBe("PENDING")
        expect(row.approved_hours).toBeNull()
    })

    it("cannot approve a request routed to themselves", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.subHead,
            date: "2026-05-14",
            head_id: ids.subHead,
            head_status: "PENDING",
        })
        const client = await clientFor("subHead")
        const { error } = await client.from("overtime_requests").update({ head_status: "APPROVED" }).eq("id", id)
        expect(error).not.toBeNull()
        expect((await read("overtime_requests", id)).head_status).toBe("PENDING")
    })
})

describe("#1318 the requester", () => {
    it("cannot approve their own undertime", async () => {
        const id = await seed("undertime_requests", { employee_id: ids.ordinary, date: "2026-05-18", hours: 1 })
        const client = await clientFor("ordinary")
        await client.from("undertime_requests").update({ status: "APPROVED" }).eq("id", id)
        expect((await read("undertime_requests", id)).status).toBe("PENDING")
    })

    it("can still withdraw their own undertime", async () => {
        const id = await seed("undertime_requests", { employee_id: ids.ordinary, date: "2026-05-19", hours: 1 })
        const client = await clientFor("ordinary")
        const { data, error } = await client
            .from("undertime_requests")
            .update({ status: "CANCELLED" })
            .eq("id", id)
            .eq("status", "PENDING")
            .select()
        expect(error).toBeNull()
        expect(data).toHaveLength(1)
    })

    it("a leave manager cannot decide their own overtime", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.leaveManager,
            date: "2026-05-20",
            head_status: "APPROVED",
        })
        const { direct, answered } = await decideBothDoors("leaveManager", id, {
            p_status: "APPROVED_PAID",
            p_approved_hours: 2,
            p_hr_notes: null,
            p_hr_id: ids.leaveManager,
        })
        expect(direct).not.toBeNull()
        expect(answered?.code).toBe("42501")
        expect((await read("overtime_requests", id)).status).toBe("PENDING")
    })

    it("HR still decides someone else's request", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.ordinary,
            date: "2026-05-21",
            head_status: "APPROVED",
        })
        const client = engineCaller("hr")
        const { error } = await client.rpc("decide_overtime_request", {
            p_request_id: id,
            p_status: "APPROVED_PAID",
            p_approved_hours: 2,
            p_hr_notes: null,
            p_hr_id: ids.hr,
        })
        expect(error).toBeNull()
        expect((await read("overtime_requests", id)).status).toBe("APPROVED_PAID")
    })
})
