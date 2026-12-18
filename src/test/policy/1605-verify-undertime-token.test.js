/**
 * A printed undertime form carries a QR code to /verify/<token>, so
 * verify_form_token must recognise an undertime token: before this it
 * returned nothing and every printed undertime form read as "not found".
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest"
import { createHash } from "node:crypto"
import { ids, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"

const svc = () => serviceClient()
const cleanup = []

const resetLimiter = async () => {
    await serviceClient().from("verification_rate_limits").delete().neq("ip_address", "")
}

beforeEach(resetLimiter)

afterEach(async () => {
    await resetLimiter()
    while (cleanup.length) await cleanup.pop()()
})

beforeAll(async () => {
    await ensureCastLoaded()
})

async function seedUndertime({ status = "APPROVED", approvalHashFor = status } = {}) {
    const date = "2026-03-10"
    const reason = "[policy-tier] private undertime reason"
    const applicationHash = createHash("sha256").update(`${ids.ordinary}||${date}|1.5|${reason}`).digest("hex")
    const approvalHash = createHash("sha256").update(`${applicationHash}|${approvalHashFor}|${ids.hr}|`).digest("hex")
    const { data, error } = await svc()
        .from("undertime_requests")
        .insert({
            employee_id: ids.ordinary,
            date,
            hours: 1.5,
            approved_hours: status === "APPROVED" ? 1 : null,
            reason,
            status,
            original_start_time: "08:00",
            original_end_time: "17:00",
            actual_start_time: "08:00",
            actual_end_time: "15:30",
            application_hash: applicationHash,
            approval_hash: approvalHash,
            hr_processed_by: ids.hr,
            hr_processed_at: new Date().toISOString(),
        })
        .select("id, verification_token")
        .single()
    if (error) throw new Error(`Seeding undertime_requests: ${error.message}`)
    cleanup.push(async () => {
        await svc().from("undertime_requests").delete().eq("id", data.id)
    })
    return data
}

describe("verify_form_token for an undertime request", () => {
    it("returns the record to an anonymous caller, with both hashes checked and no reason", async () => {
        const row = await seedUndertime()
        const { data, error } = await anonymousClient().rpc("verify_form_token", { lookup_token: row.verification_token })
        expect(error).toBeNull()
        expect(data).not.toBeNull()
        expect(data.form_type).toBe("Undertime")
        expect(data.status).toBe("APPROVED")
        expect(Number(data.total_hours)).toBe(1)
        expect(data.application_valid).toBe(true)
        expect(data.approval_valid).toBe(true)
        expect(JSON.stringify(data)).not.toContain("private undertime reason")
    })

    it("flags an approval stamp that no longer matches the record", async () => {
        const row = await seedUndertime({ status: "APPROVED", approvalHashFor: "REJECTED" })
        const { data } = await anonymousClient().rpc("verify_form_token", { lookup_token: row.verification_token })
        expect(data.application_valid).toBe(true)
        expect(data.approval_valid).toBe(false)
    })
})
