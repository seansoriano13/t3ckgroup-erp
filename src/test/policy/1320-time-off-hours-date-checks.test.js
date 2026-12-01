/**
 * #1320 (spec #1317, B2): the server refuses impossible hours and dates on
 * Time Off and overtime requests (migration 20261230130000, CHECK constraints).
 * Hours must be over 0 and at most 24; the date must be within a year of the
 * day the row is filed. A normal 2-hour overtime still files.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"

const svc = () => serviceClient()
const cleanup = []
const REASON = "[policy-tier] #1320"
const today = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)

afterEach(async () => {
    while (cleanup.length) await cleanup.pop()()
})

beforeAll(async () => {
    await ensureCastLoaded()
})

async function file(table, row) {
    const client = await clientFor("ordinary")
    const { data, error } = await client
        .from(table)
        .insert({ employee_id: ids.ordinary, date: today(), hours: 2, reason: REASON, head_id: ids.subHead, ...row })
        .select("id")
        .single()
    if (data) cleanup.push(() => svc().from(table).delete().eq("id", data.id))
    return { data, error }
}

describe("#1320 hours limits", () => {
    for (const table of ["overtime_requests", "offset_leaves", "undertime_requests"]) {
        for (const hours of [-5, 0, 500]) {
            it(`${table} refuses ${hours} hrs`, async () => {
                const { error } = await file(table, { hours })
                expect(error?.message).toMatch(/hours_range_check/)
            })
        }
    }

    it("a normal 2-hour overtime files", async () => {
        const { data, error } = await file("overtime_requests", { hours: 2 })
        expect(error).toBeNull()
        expect(data.id).toBeTruthy()
    })

    it("an overnight overtime of 21 hrs still files", async () => {
        const { error } = await file("overtime_requests", { hours: 21 })
        expect(error).toBeNull()
    })
})

describe("#1320 date range", () => {
    for (const table of ["overtime_requests", "offset_leaves", "sil_leaves", "lwop_leaves", "undertime_requests"]) {
        it(`${table} refuses the year 9999`, async () => {
            const { error } = await file(table, { date: "9999-12-31" })
            expect(error?.message).toMatch(/date_range_check/)
        })
    }

    it("refuses a date more than a year back", async () => {
        const { error } = await file("overtime_requests", { date: "2000-01-01" })
        expect(error?.message).toMatch(/date_range_check/)
    })
})
