/**
 * #1319: a head decision on a withdrawn request is refused by the server
 * (trigger `time_off_head_decision_pending_guard`, migration 20261230110000).
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"

const svc = () => serviceClient()
const cleanup = []
const REASON = "[policy-tier] #1319"

afterEach(async () => {
    while (cleanup.length) await cleanup.pop()()
})

beforeAll(async () => {
    await ensureCastLoaded()
})

async function seed(table, row) {
    const { data, error } = await svc()
        .from(table)
        .insert({ hours: 2, reason: REASON, ...row })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding ${table}: ${error.message}`)
    cleanup.push(() => svc().from(table).delete().eq("id", data.id))
    return data.id
}

async function headStatus(table, id) {
    const { data, error } = await svc().from(table).select("head_status").eq("id", id).single()
    if (error) throw new Error(error.message)
    return data.head_status
}

describe("#1319 withdrawn requests", () => {
    it("the routed head cannot approve a withdrawn undertime", async () => {
        const id = await seed("undertime_requests", {
            employee_id: ids.ordinary,
            date: "2026-05-18",
            status: "CANCELLED",
            head_id: ids.subHead,
            head_status: "PENDING",
        })
        const client = await clientFor("subHead")
        const { error } = await client.from("undertime_requests").update({ head_status: "APPROVED" }).eq("id", id)
        expect(error?.message).toMatch(/This request was withdrawn/)
        expect(await headStatus("undertime_requests", id)).toBe("PENDING")
    })

    it("the routed head still decides a pending request", async () => {
        const id = await seed("overtime_requests", {
            employee_id: ids.ordinary,
            date: "2026-05-19",
            status: "PENDING",
            head_id: ids.subHead,
            head_status: "PENDING",
        })
        // Since #1529 the head answers the Approval's head step; writing head_status directly is refused (AP403).
        const client = await clientFor("subHead")
        const { error } = await client.rpc("approval_answer", {
            p_type: "overtime", p_record: id, p_step: "head", p_answer: "approved", p_reason: null, p_detail: {},
        })
        expect(error).toBeNull()
        expect(await headStatus("overtime_requests", id)).toBe("APPROVED")
    })
})
