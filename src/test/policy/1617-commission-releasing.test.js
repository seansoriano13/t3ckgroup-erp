/**
 * Releasing a Commission Release and the Received Confirmations (#1617).
 * 20270128150000_1617_commission_releasing.sql
 *
 * checkByTwo is on the Commission Management list; finance has Finance access; dealOwner owns every
 * SOR and head is its Sales Director, so both have an amount on every line.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, ok, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const PROOF = "https://example.test/proof-of-release.pdf"
const TYPES = ["COMMISSION_RELEASED", "COMMISSION_NOT_RECEIVED", "COMMISSION_DISPUTE_ANSWERED"]

let restore
const made = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}

async function readySor(values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: "2026-02-10", ...values }).eq("id", id), "sor")
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", {
            p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-03-05" : null,
        }))
    }
    return id
}

/** A May release with `sors` approved lines, then Approved (unless approve is false). */
async function approvedRelease({ sors = 2, before, approve = true } = {}) {
    const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
    const sorIds = []
    for (let i = 0; i < sors; i++) sorIds.push(await readySor())
    const lines = await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId), "lines")
    for (const { id } of lines) {
        if (before) await before(id)
        await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: id, p_step: "approve", p_answer: "approved" }))
    }
    if (approve) await approveWholeRelease(releaseId)
    return { releaseId, sorIds, lines: lines.map((l) => l.id) }
}

const release = (key, releaseId, extra = {}) =>
    call(key, "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK-1001", p_released_on: "2026-05-15", p_proof_url: PROOF, ...extra })
const releaseRow = (id) => ok(svc().from("commission_releases").select("*").eq("id", id).single(), "release")
const notices = (releaseId, type) =>
    ok(svc().from("notifications").select("*").eq("reference_id", releaseId).eq("type", type), "notices")
const recipients = async (releaseId, type) => (await notices(releaseId, type)).map((n) => n.recipient_id).sort()

const clearReleases = async () => {
    await sql().query("delete from public.commission_releases")
    await svc().from("notifications").delete().in("type", TYPES)
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
})
beforeEach(async () => {
    await clearReleases()
    await sql().query("delete from public.commission_release_conditions")
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
})
afterAll(async () => {
    await clearReleases()
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("notifications").delete().like("type", "COMMISSION_LINE_APPROVAL%")
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("marking a Commission Release Released", () => {
    it("is Finance access or a Super Admin only", async () => {
        const { releaseId } = await approvedRelease({ sors: 1 })
        // checkByTwo is on the Commission Management list but has no Finance access.
        for (const key of ["checkByTwo", "hr", "head", "dealOwner", "ordinary"]) {
            expect((await release(key, releaseId)).error?.code, key).toBe("42501")
        }
        await done(release("finance", releaseId))
        expect(await releaseRow(releaseId)).toMatchObject({
            status: "released", released_by: ids.finance, released_on: "2026-05-15", reference_no: "CHK-1001", proof_url: PROOF,
        })
    })

    it("takes a Super Admin, without a proof file", async () => {
        const { releaseId } = await approvedRelease({ sors: 1 })
        await done(release("superAdmin", releaseId, { p_proof_url: null }))
        expect(await releaseRow(releaseId)).toMatchObject({ status: "released", proof_url: null })
    })

    it("needs an Approved release, a reference number and a date", async () => {
        const { releaseId } = await approvedRelease({ sors: 1, approve: false })
        expect((await release("finance", releaseId)).error?.code).toBe("AP409")
        await approveWholeRelease(releaseId)
        expect((await release("finance", releaseId, { p_reference: "  " })).error?.code).toBe("22023")
        expect((await release("finance", releaseId, { p_released_on: null })).error?.code).toBe("22023")
        expect((await release("finance", releaseId, { p_proof_url: "javascript:alert(1)" })).error?.code).toBe("22023")
        expect((await releaseRow(releaseId)).status).toBe("approved")
    })

    it("is final, and a double click makes one set of notices", async () => {
        const { releaseId } = await approvedRelease({ sors: 2 })
        const results = await Promise.all([release("finance", releaseId), release("finance", releaseId)])
        expect(results.filter((r) => !r.error)).toHaveLength(1)
        expect(results.find((r) => r.error).error.code).toBe("AP409")
        expect((await release("superAdmin", releaseId, { p_reference: "OTHER" })).error?.code).toBe("AP409")
        await expect(sql().query("update public.commission_releases set reference_no = 'X' where id = $1", [releaseId])).rejects.toThrow(/cannot change/)
        await expect(sql().query("update public.commission_releases set status = 'approved' where id = $1", [releaseId])).rejects.toThrow()

        // One each, whatever the number of lines.
        expect(await recipients(releaseId, "COMMISSION_RELEASED")).toEqual([ids.dealOwner, ids.head].sort())
        for (const n of await notices(releaseId, "COMMISSION_RELEASED")) {
            expect(`${n.title} ${n.message}`).not.toMatch(/₱|PHP|\d{3}\.\d{2}/)
        }
        const events = await ok(svc().from("commission_release_events").select("*").eq("release_id", releaseId).eq("action", "released"), "events")
        expect(events).toMatchObject([{ actor_id: ids.finance, detail: { referenceNo: "CHK-1001", releasedOn: "2026-05-15" } }])
    })

    it("tells nobody whose amount is taken off in full", async () => {
        const { releaseId } = await approvedRelease({
            before: (lineId) => done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids.head, p_percent: 100, p_reason: "Penalty" })),
        })
        await done(release("finance", releaseId))
        expect(await recipients(releaseId, "COMMISSION_RELEASED")).toEqual([ids.dealOwner])
    })
})

const card = (key, releaseId, employeeId) =>
    call(key, "commission_release_card", { p_release_id: releaseId, ...(employeeId ? { p_employee_id: employeeId } : {}) })
const confirm = (key, releaseId, received = true, note = null) =>
    call(key, "commission_confirm_receipt", { p_release_id: releaseId, p_received: received, p_note: note })
const reply = (key, releaseId, employee, note = "Check again, it left on Friday.") =>
    call(key, "commission_answer_dispute", { p_release_id: releaseId, p_employee_id: ids[employee], p_note: note })
const followUp = (key, releaseId) => call(key, "commission_release_confirmations", { p_release_id: releaseId })
const person = async (releaseId, employee, key = "finance") =>
    (await done(followUp(key, releaseId))).people.find((p) => p.employee.id === ids[employee])

/** A release already marked Released. */
async function released(options) {
    const made = await approvedRelease(options)
    await done(release("finance", made.releaseId))
    return made
}

/** Every key at any depth. */
const keysOf = (value, found = new Set()) => {
    if (Array.isArray(value)) value.forEach((v) => keysOf(v, found))
    else if (value && typeof value === "object") {
        for (const [key, v] of Object.entries(value)) {
            found.add(key)
            keysOf(v, found)
        }
    }
    return found
}

describe("a person's card", () => {
    it("shows their lines and a total that is the sum of the lines shown", async () => {
        const { releaseId } = await released()
        const mine = await done(card("dealOwner", releaseId))
        // 410.714285… on each SOR: 410.71 shown, and 821.42 in total (not 821.43).
        expect(mine.lines.map((l) => l.amount)).toEqual([410.71, 410.71])
        expect(mine.total).toBe(821.42)
        expect(mine).toMatchObject({ state: "waiting", canConfirm: true, releasedOn: "2026-05-15", referenceNo: "CHK-1001" })
        expect(mine.lines[0].parts).toEqual([{ role: "deal_owner", percent: 80 }])
        const keys = keysOf(mine)
        for (const key of ["contractValue", "commissionableRevenue", "commissionPool", "departmentShares", "proofUrl", "releaseAmount", "keptByCompany"]) {
            expect(keys.has(key), key).toBe(false)
        }
        expect(JSON.stringify(mine)).not.toContain(PROOF)
    })

    it("is the person's own, unless the viewer has the full view", async () => {
        const { releaseId } = await released({ sors: 1 })
        for (const key of ["hr", "head", "ordinary"]) {
            expect((await card(key, releaseId, ids.dealOwner)).error?.code, key).toBe("42501")
        }
        expect((await done(card("finance", releaseId, ids.dealOwner))).canConfirm).toBe(false)
        expect((await done(card("finance", releaseId, ids.dealOwner))).total).toBe(410.71)
    })

    it("gives someone with no amount there no card: no reference number and no date", async () => {
        const { releaseId } = await released({ sors: 1 })
        for (const [key, employeeId] of [["ordinary"], ["hr"], ["finance", ids.ordinary]]) {
            const { data, error } = await card(key, releaseId, employeeId)
            expect(data, key).toBeNull()
            expect(error?.code, key).toBe("P0002")
            expect(JSON.stringify(error), key).not.toMatch(/CHK-1001|2026-05-15/)
        }
    })

    it("has nothing before the release is Released", async () => {
        const { releaseId } = await approvedRelease({ sors: 1 })
        expect((await card("dealOwner", releaseId)).error?.code).toBe("P0002")
        expect((await confirm("dealOwner", releaseId)).error?.code).toBe("AP409")
    })

    it("gives no direct read of releases, lines or confirmations", async () => {
        await released({ sors: 1 })
        for (const table of ["commission_releases", "commission_release_lines", "commission_release_confirmations", "commission_release_events"]) {
            const { data, error } = await (await clientFor("dealOwner")).from(table).select("*")
            expect(error?.code ?? data.length, table).toBeTruthy()
            expect(data ?? [], table).toEqual([])
        }
    })
})

describe("Received Confirmation", () => {
    it("is the person's own, once, and Received is final", async () => {
        const { releaseId } = await released({ sors: 1 })
        // No amount on it, so nothing to confirm.
        expect((await confirm("finance", releaseId)).error?.code).toBe("42501")
        const results = await Promise.all([confirm("dealOwner", releaseId), confirm("dealOwner", releaseId)])
        expect(results.filter((r) => !r.error)).toHaveLength(1)
        expect((await confirm("dealOwner", releaseId, false, "No")).error?.code).toBe("AP409")
        expect(await person(releaseId, "dealOwner")).toMatchObject({
            state: "received", overdue: false, history: [{ action: "received", by: { id: ids.dealOwner }, at: expect.any(String) }],
        })
        expect((await person(releaseId, "head")).state).toBe("waiting")
    })

    it("refuses someone whose amount is taken off in full", async () => {
        const { releaseId } = await released({
            sors: 1,
            before: (lineId) => done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids.head, p_percent: 100, p_reason: "Penalty" })),
        })
        expect((await confirm("head", releaseId)).error?.code).toBe("42501")
        // As the Sales Director they still open the card for their people (#1903), with nothing of their own.
        expect((await card("head", releaseId)).data).toMatchObject({ lines: [], total: 0, state: null, canConfirm: false })
        expect(await person(releaseId, "head")).toBeUndefined()
    })

    it("has no card for someone who is no head and whose amount is taken off in full", async () => {
        const { releaseId } = await released({
            sors: 1,
            before: (lineId) => done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids.dealOwner, p_percent: 100, p_reason: "Penalty" })),
        })
        expect((await card("dealOwner", releaseId)).error?.code).toBe("P0002")
    })

    it("needs a note for Not received, then Finance answers and the person is asked again", async () => {
        const { releaseId } = await released({ sors: 1 })
        expect((await confirm("dealOwner", releaseId, false, "  ")).error?.code).toBe("22023")
        expect((await reply("finance", releaseId, "dealOwner")).error?.code).toBe("AP409")
        await done(confirm("dealOwner", releaseId, false, "Nothing in my account"))
        expect((await person(releaseId, "dealOwner")).state).toBe("disputed")
        // Waits for Finance.
        expect((await confirm("dealOwner", releaseId)).error?.code).toBe("AP409")

        // HR (is_hr) and Finance access hear of it, without amounts.
        const told = await sql().query("select id from public.employees where (is_hr or has_finance_flow) and not coalesce(is_deleted,false)")
        expect(await recipients(releaseId, "COMMISSION_NOT_RECEIVED")).toEqual(told.rows.map((r) => r.id).sort())
        expect(told.rows.map((r) => r.id)).toEqual(expect.arrayContaining([ids.hr, ids.finance]))
        for (const n of await notices(releaseId, "COMMISSION_NOT_RECEIVED")) expect(n.message).not.toMatch(/₱|PHP|account/)

        for (const key of ["hr", "checkByTwo", "dealOwner", "head"]) {
            expect((await reply(key, releaseId, "dealOwner")).error?.code, key).toBe("42501")
        }
        expect((await reply("finance", releaseId, "dealOwner", " ")).error?.code).toBe("22023")
        await done(reply("finance", releaseId, "dealOwner"))
        expect(await recipients(releaseId, "COMMISSION_DISPUTE_ANSWERED")).toEqual([ids.dealOwner])
        expect(await done(card("dealOwner", releaseId))).toMatchObject({ state: "waiting", canConfirm: true })
        await done(confirm("dealOwner", releaseId))
        expect((await person(releaseId, "dealOwner")).history).toMatchObject([
            { action: "not_received", note: "Nothing in my account", by: { id: ids.dealOwner } },
            { action: "answered", note: "Check again, it left on Friday.", by: { id: ids.finance } },
            { action: "received", by: { id: ids.dealOwner } },
        ])
    })

    it("does not tell the person who raised the dispute about their own", async () => {
        const { releaseId } = await released({ sors: 1 })
        await ok(svc().from("employees").update({ is_hr: true }).eq("id", ids.dealOwner), "hr")
        try {
            await done(confirm("dealOwner", releaseId, false, "Missing"))
            expect(await recipients(releaseId, "COMMISSION_NOT_RECEIVED")).not.toContain(ids.dealOwner)
        } finally {
            await ok(svc().from("employees").update({ is_hr: false }).eq("id", ids.dealOwner), "hr back")
        }
    })
})

describe("who has confirmed", () => {
    const MONEY = ["total", "amount", "lines", "parts", "percent", "proofUrl", "referenceNo", "note", "count", "lineCount", "approvedCount", "waitingCount", "releaseAmount"]

    it("shows HR names and states, and no amount, count, line or proof file", async () => {
        const { releaseId } = await released()
        await done(confirm("dealOwner", releaseId, false, "I only got 100.00"))
        const seen = await done(followUp("hr", releaseId))
        expect(seen.people.map((p) => [p.employee.id, p.state]).sort()).toEqual([[ids.dealOwner, "disputed"], [ids.head, "waiting"]].sort())
        const list = await done(call("hr", "commission_follow_up_releases"))
        expect(list).toMatchObject([{ id: releaseId, kind: "may", year: 2026, releasedOn: "2026-05-15" }])
        for (const payload of [seen, list]) {
            const keys = keysOf(payload)
            for (const key of MONEY) expect(keys.has(key), key).toBe(false)
            expect(JSON.stringify(payload)).not.toMatch(/410\.71|821\.42|100\.00|example\.test/)
        }
        expect((await call("hr", "commission_release", { p_release_id: releaseId })).error?.code).toBe("42501")
    })

    it("shows Finance the notes and the proof file, and refuses everyone else", async () => {
        const { releaseId } = await released({ sors: 1 })
        expect(await done(followUp("finance", releaseId))).toMatchObject({ canAnswer: true })
        expect((await done(followUp("checkByTwo", releaseId))).canAnswer).toBe(false)
        expect(await done(call("finance", "commission_release", { p_release_id: releaseId }))).toMatchObject({
            status: "released", referenceNo: "CHK-1001", proofUrl: PROOF, releasedOn: "2026-05-15", releasedBy: { id: ids.finance },
        })
        for (const key of ["dealOwner", "head", "ordinary", "logistics"]) {
            expect((await followUp(key, releaseId)).error?.code, key).toBe("42501")
            expect(await done(call(key, "commission_follow_up_releases")), key).toEqual([])
        }
    })

    it("flags anyone not confirmed 7 days after the release, by the Manila day it was marked Released", async () => {
        const { releaseId } = await released({ sors: 1 })
        const markedDaysAgo = async (days) => {
            // One connection, with the Released lock trigger off, to move the time it was marked.
            const client = await sql().connect()
            try {
                await client.query("set session_replication_role = replica")
                // 23:30 Manila on that day.
                await client.query(
                    `update public.commission_releases
                        set released_at = (((now() at time zone 'Asia/Manila')::date - $2::int) + time '23:30') at time zone 'Asia/Manila'
                      where id = $1`, [releaseId, days])
                await client.query("set session_replication_role = origin")
            } finally {
                client.release()
            }
        }
        await done(confirm("dealOwner", releaseId))
        await markedDaysAgo(6)
        expect((await person(releaseId, "head")).overdue).toBe(false)
        await markedDaysAgo(7)
        expect((await person(releaseId, "head", "hr")).overdue).toBe(true)
        expect((await person(releaseId, "dealOwner")).overdue).toBe(false)
    })
})
