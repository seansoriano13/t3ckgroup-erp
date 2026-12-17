/**
 * Spec #1317 review follow-up (migration 20261230140000): HR cannot decide an
 * overtime or undertime request twice; only a PENDING request can be decided.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest"
import { ids, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { engineCaller } from "./support/engineCaller.js"

const svc = () => serviceClient()
const cleanup = []
const REASON = "[policy-tier] #1317 review checks"

afterEach(async () => {
    while (cleanup.length) await cleanup.pop()()
})

beforeAll(async () => {
    await ensureCastLoaded()
})

async function seed(table, row) {
    const { data, error } = await svc()
        .from(table)
        .insert({ hours: 3, reason: REASON, head_status: "APPROVED", ...row })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding ${table}: ${error.message}`)
    cleanup.push(() => svc().from(table).delete().eq("id", data.id))
    return data.id
}

function decide(client, fn, id, status) {
    return client.rpc(fn, {
        p_request_id: id,
        p_status: status,
        p_approved_hours: null,
        p_hr_notes: null,
        p_hr_id: ids.hr,
    })
}

describe("#1317 decide refuses a request that is not PENDING", () => {
    it("overtime: a rejected request cannot be approved", async () => {
        const id = await seed("overtime_requests", { employee_id: ids.ordinary, date: "2026-05-24", status: "REJECTED" })
        const client = engineCaller("hr")
        const { error } = await decide(client, "decide_overtime_request", id, "APPROVED_PAID")
        expect(error?.message).toMatch(/already been decided/)
        const { data } = await svc().from("overtime_requests").select("status").eq("id", id).single()
        expect(data.status).toBe("REJECTED")
    })

    it("undertime: an approved request cannot be rejected", async () => {
        const id = await seed("undertime_requests", { employee_id: ids.ordinary, date: "2026-05-24", status: "APPROVED" })
        const client = engineCaller("hr")
        const { error } = await decide(client, "decide_undertime_request", id, "REJECTED")
        expect(error?.message).toMatch(/already been decided/)
        const { data } = await svc().from("undertime_requests").select("status").eq("id", id).single()
        expect(data.status).toBe("APPROVED")
    })
})
