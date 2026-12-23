/**
 * Only Regular employees are paid from a Commission Release (#1902, spec #1898).
 * 20270131130000_1902_commission_regular_only.sql
 *
 * dealOwner owns every SOR and head is its Sales Director, so both have a share on every line. ipasSigner and
 * warehouse are the two Commission Final Approvers; checkByTwo is on the Commission Management list.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const FIRST = "ipasSigner"
const SECOND = "warehouse"
// The people whose status these tests move.
const MOVED = ["dealOwner", "head", "ordinary", "logistics"]

let restore
const made = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const setPerson = (key, values) => ok(svc().from("employees").update(values).eq("id", ids[key]), `changing ${key}`)
const setStatus = (key, employment_status) => setPerson(key, { employment_status })
const allRegular = async () => {
    for (const key of MOVED) await setPerson(key, { employment_status: "Regular", is_deleted: false })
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
const newDraft = (kind = "may") => done(call("superAdmin", "commission_create_release", { p_kind: kind, p_year: kind === "catch_up" ? null : 2026 }))
const linesOf = async (releaseId) =>
    (await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).eq("status", "in_release"), "lines")).map((l) => l.id)
const approveLine = (lineId) =>
    done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))

/** A Draft whose lines are all approved: ready for the two Final Approvers. */
async function readyRelease({ kind = "may", sors = 1, adjust } = {}) {
    const releaseId = await newDraft(kind)
    for (let i = 0; i < sors; i++) await readySor()
    const lines = await linesOf(releaseId)
    expect(lines).toHaveLength(sors)
    for (const id of lines) {
        if (adjust) await adjust(id)
        await approveLine(id)
    }
    return releaseId
}

const shown = (releaseId, key = "finance") => done(call(key, "commission_release", { p_release_id: releaseId }))
const personOn = (line, key) => line.people.find((p) => p.employee.id === ids[key])
const warned = (key = "hr") => done(call(key, "commission_draft_not_regular"))
const markReleased = (releaseId) =>
    done(call("finance", "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK-1", p_released_on: "2026-05-15" }))
const cents = (n) => Math.round(n * 100)
const expectAddsUp = (line) =>
    expect(cents(line.releaseAmount) + cents(line.keptByCompany) + cents(line.unassignedAmount) + cents(line.rounding)).toBe(cents(line.commissionPool))

const clear = async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await sql().query("delete from public.commission_position_holders")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
    await allRegular()
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await ok(svc().from("ipas_signer_lists").insert({ list_key: "commission_management", employee_id: ids.checkByTwo }), "management")
})
beforeEach(clear)
afterAll(async () => {
    await clear()
    await svc().from("ipas_signer_lists").delete().eq("list_key", "commission_management")
    await restore()
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("who is paid", () => {
    it("pays someone on probation at the Contract Date and at line approval who is Regular at release approval", async () => {
        await setStatus("dealOwner", "Probationary")
        const releaseId = await readyRelease()
        await setStatus("dealOwner", "Regular")
        await approveWholeRelease(releaseId)

        const [line] = (await shown(releaseId)).lines
        expect(personOn(line, "dealOwner")).toMatchObject({ releaseAmount: 410.71, employment: { status: "Regular", regular: true } })
        expect(personOn(line, "dealOwner")).not.toHaveProperty("notRegular")
        expect(line.keptByCompany).toBe(0)
        expectAddsUp(line)
    })

    it("keeps the share of someone Regular at line approval and no longer Regular at release approval", async () => {
        const releaseId = await readyRelease({ sors: 2 })
        const before = (await shown(releaseId)).lines
        await setStatus("dealOwner", "Probationary")
        await approveWholeRelease(releaseId)

        const { lines } = await shown(releaseId)
        const today = (await sql().query("select ((now() at time zone 'Asia/Manila')::date)::text as d")).rows[0].d
        for (const [i, line] of lines.entries()) {
            expect(personOn(line, "dealOwner")).toMatchObject({
                amount: 410.71, releaseAmount: 0, employment: { status: "Probationary", regular: false },
                notRegular: { status: "Probationary", removed: false, keptAmount: 410.71 },
            })
            // It stays with the company: nobody else gets more.
            expect(personOn(line, "head").releaseAmount).toBe(personOn(before[i], "head").releaseAmount)
            expect(line).toMatchObject({ regularOn: today, keptByCompany: 410.71, releaseAmount: 102.68, unassignedAmount: before[i].unassignedAmount })
            expectAddsUp(line)
        }
    })

    it.each([
        ["blank", null, null],
        ["only spaces", "  ", null],
        ["written another way", "regular", "regular"],
        ["OJT", "OJT", "OJT"],
    ])("does not pay someone whose status is %s", async (_what, status, kept) => {
        await setStatus("dealOwner", status)
        const releaseId = await readyRelease()
        expect((await warned()).people).toMatchObject([{ employee: { id: ids.dealOwner }, status: kept, removed: false }])
        await approveWholeRelease(releaseId)
        const [line] = (await shown(releaseId)).lines
        expect(personOn(line, "dealOwner")).toMatchObject({ releaseAmount: 0, notRegular: { status: kept, keptAmount: 410.71 } })
    })

    it("counts an adjustment first: the rest is what is kept for the status", async () => {
        const releaseId = await readyRelease({
            adjust: (lineId) => done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids.dealOwner, p_percent: 50, p_reason: "Penalty" })),
        })
        await setStatus("dealOwner", "Probationary")
        await approveWholeRelease(releaseId)
        const [line] = (await shown(releaseId)).lines
        expect(personOn(line, "dealOwner")).toMatchObject({ amount: 410.71, releaseAmount: 0, adjustment: { percent: 50 }, notRegular: { keptAmount: 205.36 } })
        expect(line.keptByCompany).toBe(410.71)
        expectAddsUp(line)
    })

    it("applies to the 2026 catch-up", async () => {
        await setStatus("dealOwner", "Probationary")
        const releaseId = await readyRelease({ kind: "catch_up" })
        expect(await warned()).toMatchObject({ kind: "catch_up", people: [{ employee: { id: ids.dealOwner } }] })
        await approveWholeRelease(releaseId)
        const [line] = (await shown(releaseId)).lines
        expect(personOn(line, "dealOwner")).toMatchObject({ releaseAmount: 0, notRegular: { status: "Probationary" } })
        expect(personOn(line, "head").releaseAmount).toBe(102.68)
        expectAddsUp(line)
    })

    it("does not change an Approved release when a status changes afterwards, either way", async () => {
        await setStatus("dealOwner", "Probationary")
        const releaseId = await readyRelease()
        await approveWholeRelease(releaseId)
        const fixed = await shown(releaseId)
        await setStatus("dealOwner", "Regular")
        await setStatus("head", "Probationary")
        expect(await shown(releaseId)).toEqual(fixed)
        await markReleased(releaseId)
        expect((await shown(releaseId)).lines).toEqual(fixed.lines)
        expect((await done(call("head", "commission_release_card", { p_release_id: releaseId }))).total).toBe(102.68)
    })

    it("says in the release's history who was not paid for their status, with no amount", async () => {
        await setStatus("dealOwner", null)
        const releaseId = await readyRelease({ sors: 2 })
        await approveWholeRelease(releaseId)
        const [event] = await ok(svc().from("commission_release_events").select("detail").eq("release_id", releaseId).eq("action", "release_approved"), "events")
        expect(event.detail.notRegular).toEqual([{ employeeId: ids.dealOwner, name: expect.any(String), status: null }])
    })
})

describe("a deleted employee", () => {
    it("is not paid for a Sales role, even with the status Regular", async () => {
        const releaseId = await readyRelease()
        await setPerson("dealOwner", { is_deleted: true })
        expect((await warned()).people).toMatchObject([{ employee: { id: ids.dealOwner }, status: "Regular", removed: true }])
        await approveWholeRelease(releaseId)
        const [line] = (await shown(releaseId)).lines
        expect(personOn(line, "dealOwner")).toMatchObject({ releaseAmount: 0, notRegular: { removed: true, keptAmount: 410.71 } })
        expect(personOn(line, "head").releaseAmount).toBe(102.68)
        expectAddsUp(line)
    })

    it("leaves a co-holder's even share on an approved line as it was", async () => {
        const department = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "department")
        const position = await ok(svc().from("commission_positions").insert({ department_id: department.id, name: "Rigger", allocation_percent: 100 }).select("id").single(), "position")
        await ok(svc().from("commission_position_holders").insert(["ordinary", "logistics"].map((k) => ({ position_id: position.id, employee_id: ids[k] }))), "holders")
        const releaseId = await readyRelease()
        const share = personOn((await shown(releaseId)).lines[0], "logistics").amount
        await setPerson("ordinary", { is_deleted: true })
        await approveWholeRelease(releaseId)
        const [line] = (await shown(releaseId)).lines
        expect(personOn(line, "logistics")).toMatchObject({ amount: share, releaseAmount: share })
        expect(personOn(line, "ordinary")).toMatchObject({ amount: share, releaseAmount: 0, notRegular: { removed: true, keptAmount: share } })
        expect(line.keptByCompany).toBe(share)
        expectAddsUp(line)
    })

    it("still has their share as a Position Holder on a line that is not approved yet, and it is on the Draft's list (#1898)", async () => {
        const department = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "department")
        const position = await ok(svc().from("commission_positions").insert({ department_id: department.id, name: "Packer", allocation_percent: 100 }).select("id").single(), "position")
        await ok(svc().from("commission_position_holders").insert(["ordinary", "logistics"].map((k) => ({ position_id: position.id, employee_id: ids[k] }))), "holders")
        const sorId = await readySor()
        const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        const [before] = (await shown(releaseId)).lines
        await setPerson("ordinary", { is_deleted: true })

        const [line] = (await shown(releaseId)).lines
        const share = personOn(before, "logistics").amount
        for (const key of ["ordinary", "logistics"]) expect(personOn(line, key).amount, key).toBe(share)
        expect(line.unassignedAmount).toBe(before.unassignedAmount)
        expect((await warned()).people).toMatchObject([{ employee: { id: ids.ordinary }, status: "Regular", removed: true }])
        const holders = (await done(call("finance", "commission_sor_view", { p_opportunity_id: sorId }))).split.departmentShares.flatMap((d) => d.positions ?? []).find((p) => p.id === position.id)
        expect(holders).toMatchObject({ unattributedPercent: 0, holders: expect.arrayContaining([expect.objectContaining({ percent: 50, employee: expect.objectContaining({ id: ids.ordinary }) })]) })

        // They get no view and no right to tick from it.
        for (const [fn, args] of [["commission_sor_view", { p_opportunity_id: sorId }], ["commission_person", {}], ["commission_dashboard", { p_scope: "ALL" }], ["commission_won_projects", {}],
            ["commission_tick_condition", { p_opportunity_id: sorId, p_condition: "project_completion" }], ["commission_release_readiness", {}]]) {
            expect((await call("ordinary", fn, args)).error?.code, fn).toBe("42501")
        }

        await approveLine((await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).single(), "line")).id)
        await approveWholeRelease(releaseId)
        const [paid] = (await shown(releaseId)).lines
        expect(personOn(paid, "ordinary")).toMatchObject({ amount: share, releaseAmount: 0, notRegular: { removed: true, keptAmount: share } })
        expect(personOn(paid, "logistics").releaseAmount).toBe(share)
        expect(paid.keptByCompany).toBe(share)
        expectAddsUp(paid)
    })
})

describe("after the release", () => {
    it("asks nothing of someone who is not paid, and shows them no amount", async () => {
        await setStatus("dealOwner", "Probationary")
        const releaseId = await readyRelease({ sors: 2 })
        await approveWholeRelease(releaseId)
        await markReleased(releaseId)

        const told = await ok(svc().from("notifications").select("recipient_id").eq("reference_id", releaseId).eq("type", "COMMISSION_RELEASED"), "notices")
        expect(told.map((n) => n.recipient_id)).toEqual([ids.head])
        expect((await call("dealOwner", "commission_release_card", { p_release_id: releaseId })).error?.code).toBe("P0002")
        expect((await call("dealOwner", "commission_confirm_receipt", { p_release_id: releaseId, p_received: true })).error?.code).toBe("42501")
        expect((await done(call("dealOwner", "commission_person"))).releases).toEqual([])
        const followUp = await done(call("hr", "commission_release_confirmations", { p_release_id: releaseId }))
        expect(followUp.people.map((p) => p.employee.id)).toEqual([ids.head])
    })
})

describe("the Draft's list", () => {
    it("names who is not Regular once, with no amount, to HR and the full view", async () => {
        await setStatus("dealOwner", null)
        await setStatus("head", "Probationary")
        const releaseId = await readyRelease({ sors: 2 })
        // One more line, not approved yet: its figures are live.
        await readySor()
        for (const key of ["hr", "finance", "checkByTwo", "superAdmin"]) {
            const list = await warned(key)
            expect(Object.keys(list).sort(), key).toEqual(["id", "kind", "people", "year"])
            expect(list.id).toBe(releaseId)
            expect(list.people).toHaveLength(2)
            expect(list.people).toEqual(expect.arrayContaining([
                { employee: { id: ids.dealOwner, name: expect.any(String) }, status: null, removed: false },
                { employee: { id: ids.head, name: expect.any(String) }, status: "Probationary", removed: false },
            ]))
        }
    })

    it("gives anyone else nothing", async () => {
        await setStatus("dealOwner", null)
        await readyRelease()
        for (const key of ["dealOwner", "head", "ordinary"]) expect(await warned(key), key).toBeNull()
        // The helpers are not open either.
        for (const [fn, args] of [
            ["_commission_employment", { p_employee_id: ids.dealOwner }],
            ["_commission_figures_regular_only", { p_figures: { people: [] }, p_day: "2026-05-01" }],
            ["_commission_figures_added_up", { p_figures: { people: [] } }],
        ]) expect((await call("superAdmin", fn, args)).error, fn).not.toBeNull()
    })

    it("follows the status while it is a Draft, and is gone once Approved", async () => {
        await setStatus("dealOwner", null)
        const releaseId = await readyRelease()
        expect((await warned()).people).toHaveLength(1)
        await setStatus("dealOwner", "Regular")
        expect((await warned()).people).toEqual([])
        await approveWholeRelease(releaseId)
        expect(await warned()).toBeNull()
    })

    it("leaves out a line that was held back", async () => {
        await setStatus("dealOwner", null)
        const releaseId = await newDraft()
        await readySor()
        const [lineId] = await linesOf(releaseId)
        await done(call("checkByTwo", "commission_set_line_aside", { p_line_id: lineId, p_how: "held_back", p_reason: "Papers" }))
        expect((await warned()).people).toEqual([])
    })

    it("shows the second Final Approver the change, and leaves the first yes standing", async () => {
        const releaseId = await readyRelease()
        await setFinalApprovers(FIRST, SECOND)
        await done(finalYes(FIRST, releaseId))
        await setStatus("head", "Probationary")
        expect((await shown(releaseId, SECOND)).finalApproval.people.map((p) => p.approved)).toEqual([true, false])
        expect((await warned(SECOND)).people).toMatchObject([{ employee: { id: ids.head }, status: "Probationary" }])
        await done(finalYes(SECOND, releaseId))
        const release = await shown(releaseId)
        expect(release.status).toBe("approved")
        expect(personOn(release.lines[0], "head").releaseAmount).toBe(0)
    })
})

describe("the estimate", () => {
    it("still has the full share, with the person's own status beside it", async () => {
        await setStatus("dealOwner", "Probationary")
        await readySor()
        expect((await done(call("dealOwner", "commission_person"))).realized).toMatchObject([{ amount: 410.71 }])
        expect(await done(call("dealOwner", "commission_person_employment"))).toEqual({ status: "Probationary", regular: false })
        expect(await done(call("finance", "commission_person_employment", { p_employee_id: ids.dealOwner }))).toEqual({ status: "Probationary", regular: false })
        for (const key of ["hr", "head", "ordinary"]) {
            expect((await call(key, "commission_person_employment", { p_employee_id: ids.dealOwner })).error?.code, key).toBe("42501")
        }
    })
})
