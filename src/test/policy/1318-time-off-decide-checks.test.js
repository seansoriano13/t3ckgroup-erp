/**
 * #1318 follow-up (migration 20261230110000): HR's overtime decision cannot
 * approve more hours than were asked for, and a decision that moves a leave
 * balance must change exactly one employee row.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest"
import { ids, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { engineCaller } from "./support/engineCaller.js"

const svc = () => serviceClient()
const cleanup = []
const REASON = "[policy-tier] #1318 decide checks"

afterEach(async () => {
    while (cleanup.length) await cleanup.pop()()
})

beforeAll(async () => {
    await ensureCastLoaded()
})

async function seedOvertime(row) {
    const { data, error } = await svc()
        .from("overtime_requests")
        .insert({ hours: 3, reason: REASON, status: "PENDING", head_status: "APPROVED", ...row })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding overtime: ${error.message}`)
    cleanup.push(() => svc().from("overtime_requests").delete().eq("id", data.id))
    return data.id
}

async function offsetBalance(id) {
    const { data, error } = await svc().from("employees").select("offset_hours_balance").eq("id", id).single()
    if (error) throw new Error(error.message)
    return Number(data.offset_hours_balance ?? 0)
}

function decide(client, id, status, hours) {
    return client.rpc("decide_overtime_request", {
        p_request_id: id,
        p_status: status,
        p_approved_hours: hours,
        p_hr_notes: null,
        p_hr_id: ids.hr,
    })
}

describe("#1318 overtime decision checks", () => {
    it("refuses approving more overtime hours than were requested", async () => {
        const id = await seedOvertime({ employee_id: ids.ordinary, date: "2026-05-22" })
        const client = engineCaller("hr")
        const { error } = await decide(client, id, "APPROVED_PAID", 30)
        expect(error?.message).toMatch(/cannot exceed the requested hours/)
        const { data } = await svc().from("overtime_requests").select("status, approved_hours").eq("id", id).single()
        expect(data.status).toBe("PENDING")
        expect(data.approved_hours).toBeNull()
    })

    it("approving as Offset adds exactly the approved hours to one balance", async () => {
        const before = await offsetBalance(ids.ordinary)
        cleanup.push(() =>
            svc().from("employees").update({ offset_hours_balance: before }).eq("id", ids.ordinary),
        )
        const id = await seedOvertime({ employee_id: ids.ordinary, date: "2026-05-23" })
        const client = engineCaller("hr")
        const { error } = await decide(client, id, "APPROVED_OFFSET", 2)
        expect(error).toBeNull()
        expect(await offsetBalance(ids.ordinary)).toBeCloseTo(before + 2, 2)
    })
})
