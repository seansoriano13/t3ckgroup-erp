/**
 * Approving a Commission Release (#1616): the shared Approval contract with the release line's fixture,
 * then the fixed copy, taking an approval back, and what is locked once the whole release is Approved
 * (who approves the whole release: 1901-commission-final-approvers.test.js).
 * 20270128140000_1616_commission_release_approval.sql
 *
 * checkByTwo is on the Commission Management list and is asked; superAdmin may approve without being
 * asked; finance sees every figure but approves nothing; dealOwner owns every SOR.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup as commissionSetup } from "./support/commission.js"
import { purgeEngine, runApprovalContract } from "./support/approvalContract.js"

const svc = () => serviceClient()
const TYPE = "commission_line"
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]

let restore
let driverId
const made = []

const call = async (key, fn, args) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const tick = (condition, sorId) =>
    call("superAdmin", "commission_tick_condition", {
        p_opportunity_id: sorId,
        p_condition: condition,
        p_collected_on: condition === "full_collection" ? "2026-03-05" : null,
    })
const undo = (condition, sorId, reason = "Wrong SOR") =>
    call("superAdmin", "commission_undo_condition", { p_opportunity_id: sorId, p_condition: condition, p_reason: reason })
const update = (id, values) => ok(svc().from("sales_opportunities").update(values).eq("id", id), "sor")

async function readySor(values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await update(id, { project_type: "SSP", contract_date: "2026-02-10", ...values })
    for (const c of TICKS) await done(tick(c, id))
    return id
}

const draft = async () => {
    const found = await ok(svc().from("commission_releases").select("id").eq("status", "draft").maybeSingle(), "draft")
    if (found) return found.id
    // Any year not used yet, so one file can approve several releases.
    const used = await ok(svc().from("commission_releases").select("year"), "years")
    const year = Math.max(2025, ...used.map((r) => r.year)) + 1
    return done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: year }))
}
const lineRow = (lineId) => ok(svc().from("commission_release_lines").select("*").eq("id", lineId).single(), "line")
const lineFor = async (releaseId, sorId) =>
    (await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).eq("opportunity_id", sorId).single(), "line of")).id
/** A ready SOR on the Draft: { sorId, releaseId, lineId }. */
const open = async (values) => {
    const releaseId = await draft()
    const sorId = await readySor(values)
    return { sorId, releaseId, lineId: await lineFor(releaseId, sorId) }
}

const answer = (key, lineId, extra = {}) =>
    call(key, "approval_answer", { p_type: TYPE, p_record: lineId, p_step: "approve", p_answer: "approved", ...extra })
const takeBack = (key, lineId, reason = "Wrong figures") =>
    call(key, "approval_take_back", { p_type: TYPE, p_record: lineId, p_step: "approve", p_reason: reason })
const aside = (lineId, how) => call("checkByTwo", "commission_set_line_aside", { p_line_id: lineId, p_how: how, p_reason: "Papers" })
const adjust = (lineId, percent = 50) =>
    call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids.dealOwner, p_percent: percent, p_reason: "Quota" })
const shownLine = async (releaseId, lineId) =>
    (await done(call("finance", "commission_release", { p_release_id: releaseId }))).lines.find((l) => l.id === lineId)
/** A line's figures as served, without what changes as it is approved. */
const figuresOf = ({ history: _history, approved: _approved, fingerprint: _fingerprint, ...figures }) => figures
const management = async (sorId, key = "dealOwner") =>
    (await done(call(key, "commission_sor_conditions", { p_opportunity_id: sorId }))).conditions.find((c) => c.key === "management_approval")
const approvalState = async (lineId) =>
    (await ok(svc().from("approvals").select("state").eq("type_key", TYPE).eq("record_id", lineId).single(), "approval")).state
const answersOf = async (lineId) => {
    const a = await ok(svc().from("approvals").select("id").eq("type_key", TYPE).eq("record_id", lineId).single(), "approval")
    return ok(svc().from("approval_answers").select("*").eq("approval_id", a.id).order("answered_at"), "answers")
}
const bells = async (lineId, key, type = "COMMISSION_LINE_APPROVAL_NEEDED") =>
    ok(svc().from("notifications").select("*").eq("reference_id", lineId).eq("type", type).eq("recipient_id", ids[key]), "bells")

const clearReleases = () => sql().query("delete from public.commission_releases")

const setup = async () => {
    if (restore) return
    restore = await commissionSetup()
    const { id: operations } = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "operations")
    driverId = (await ok(svc().from("commission_positions").insert({ department_id: operations, name: "Driver", allocation_percent: 100 }).select("id").single(), "driver")).id
    await ok(svc().from("commission_position_holders").insert({ position_id: driverId, employee_id: ids.dealOwner }), "holder")
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
}
const teardown = async () => {
    if (!restore) return
    await clearReleases()
    await svc().from("notifications").delete().like("type", "COMMISSION_LINE_APPROVAL%")
    await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
    made.length = 0
    restore = undefined
}

runApprovalContract({
    typeKey: TYPE,
    stepKey: "approve",
    yes: "approved",
    no: null,
    asked: "checkByTwo",
    notAsked: "ordinary",
    cannotRead: "ordinary",
    canChange: true,
    setup,
    teardown,
    open: async () => (await open()).lineId,
    fields: async (lineId) => {
        const l = await lineRow(lineId)
        return { state: l.approved_at ? "approved" : "waiting", by: l.approved_by, reason: null }
    },
    // A tick gone behind the app's back: the line is still on the Draft, and Apply refuses it.
    breakApply: async (lineId) => {
        const { opportunity_id } = await lineRow(lineId)
        await ok(svc().from("commission_release_conditions").delete().eq("opportunity_id", opportunity_id).eq("condition", "hr_clearance"), "untick")
    },
    bells: (lineId, who) => bells(lineId, who),
    // There is no other way: a signed-in person has no grant on the lines.
    oldPath: async (lineId, who) =>
        (await clientFor(who)).from("commission_release_lines").update({ approved_by: ids[who], approved_at: new Date().toISOString(), approved_figures: {} }).eq("id", lineId),
    oldPathRefused: true,
    oldFieldWrite: (lineId) =>
        ok(svc().from("commission_release_lines").update({ approved_by: ids.checkByTwo, approved_at: new Date().toISOString(), approved_figures: {} }).eq("id", lineId), "direct"),
})

describe("Approving a Commission Release", () => {
    beforeAll(async () => {
        await ensureCastLoaded()
        await setup()
    })
    beforeEach(async () => {
        await clearReleases()
        await sql().query("delete from public.commission_release_conditions")
    })
    afterAll(async () => {
        await teardown()
        await purgeEngine(TYPE)
        await clearFinalApproval()
    })

    it("lets only the Commission Management list or a Super Admin approve a line", async () => {
        const { lineId } = await open()
        for (const key of ["finance", "dealOwner", "head", "hr", "ordinary"]) {
            expect((await answer(key, lineId)).error?.code, key).toBe("42501")
        }
        // Finance reads the Approval but is not asked; a normal employee reads nothing.
        expect((await done(call("finance", "approval_for_record", { p_type: TYPE, p_record: lineId }))).can_answer).toBe(false)
        expect(await done(call("dealOwner", "approval_for_record", { p_type: TYPE, p_record: lineId }))).toBeNull()
        expect(await bells(lineId, "superAdmin")).toHaveLength(0)
        await done(answer("superAdmin", lineId))
        expect((await lineRow(lineId)).approved_by).toBe(ids.superAdmin)
    })

    it("keeps the approved figures when the rate, holders, override or adjustment change", async () => {
        const { sorId, releaseId, lineId } = await open()
        await done(adjust(lineId, 10))
        const before = figuresOf(await shownLine(releaseId, lineId))
        await done(answer("checkByTwo", lineId))

        await ok(svc().from("commission_rates").insert({ rate_type: "POOL", percent: 5, effective_from: "2026-02-01" }), "rate")
        await ok(svc().from("commission_position_holders").delete().eq("position_id", driverId), "holder")
        await done(call("superAdmin", "commission_set_sor_departments", {
            p_opportunity_id: sorId,
            p_allocations: (await ok(svc().from("commission_departments").select("id, key"), "departments")).map((d) => ({ departmentId: d.id, percent: d.key === "operations" ? 100 : 0 })),
        }))
        expect((await adjust(lineId, 90)).error?.message).toMatch(/Take the approval back first/)
        expect((await aside(lineId, "held_back")).error?.message).toMatch(/Take the approval back first/)
        expect((await aside(lineId, "paid_outside")).error?.message).toMatch(/Take the approval back first/)

        const after = await shownLine(releaseId, lineId)
        expect(figuresOf(after)).toEqual(before)
        expect(after.approved.by.id).toBe(ids.checkByTwo)
        expect((await lineRow(lineId)).approved_figures.commissionPool).toBe(before.commissionPool)

        // Approving again never retakes the copy.
        expect((await answer("checkByTwo", lineId)).error?.message).toMatch(/already approved/)

        // Only taking the approval back makes the line live again.
        await done(takeBack("checkByTwo", lineId))
        const live = await shownLine(releaseId, lineId)
        expect(live.approved).toBeNull()
        expect(live.rates).not.toEqual(before.rates)

        await ok(svc().from("commission_rates").delete().eq("percent", 5), "rate back")
        await ok(svc().from("commission_position_holders").insert({ position_id: driverId, employee_id: ids.dealOwner }), "holder back")
    })

    // (#1898) A change on the SOR itself is not one of those: the wrong person or amount would be paid.
    describe("when the SOR changes under an approved line", () => {
        /** Saved by a person, as the SOR window does. */
        const save = async (sorId, values) => ok((await clientFor("superAdmin")).from("sales_opportunities").update(values).eq("id", sorId), "save")
        const cleared = async (releaseId) =>
            ok(svc().from("commission_release_events").select("reason, actor_id, detail").eq("release_id", releaseId).eq("action", "approval_cleared"), "events")

        it.each([
            ["the contract value", { expected_value: 999000 }, (line) => expect(line.contractValue).toBe(999000)],
            ["the project type", { project_type: "CP" }, (line) => expect(line.people.find((p) => p.employee.id === ids.dealOwner).parts.find((x) => x.role).percent).toBe(60)],
            ["the Deal Owner", { deal_owner_id: ids.support }, (line) => expect(line.people.some((p) => p.employee.id === ids.support)).toBe(true)],
            ["the Sales Director", { sales_director_id: null }, (line) => expect(line.people.some((p) => p.employee.id === ids.head)).toBe(false)],
            ["a Supporting Sales", { project_type: "CP", support_sales_2_id: ids.support }, (line) => expect(line.people.some((p) => p.employee.id === ids.support)).toBe(true)],
        ])("%s clears the approval with a history line, and Management is asked again", async (_what, values, shows) => {
            const { sorId, releaseId, lineId } = await open()
            await done(answer("checkByTwo", lineId))
            await setFinalApprovers("ipasSigner", "warehouse")
            await done(finalYes("ipasSigner", releaseId))
            const asked = (await bells(lineId, "checkByTwo")).length

            await save(sorId, values)
            expect(await lineRow(lineId)).toMatchObject({ status: "in_release", approved_at: null, approved_by: null, approved_figures: null })
            expect(await cleared(releaseId)).toEqual([{ reason: "The SOR was changed.", actor_id: ids.superAdmin, detail: expect.objectContaining({ approvedBy: ids.checkByTwo }) }])
            expect(await approvalState(lineId)).toBe("waiting")
            expect((await answersOf(lineId))[0]).toMatchObject({ cleared_reason: "The SOR was changed.", cleared_by: ids.superAdmin })
            expect(await bells(lineId, "checkByTwo")).toHaveLength(asked + 1)
            shows(await shownLine(releaseId, lineId))
            // And a first final yes with it.
            const { finalApproval } = await done(call("finance", "commission_release", { p_release_id: releaseId }))
            expect(finalApproval.people.map((p) => p.approved)).toEqual([false, false])
            await done(answer("checkByTwo", lineId))
        })

        it("a Contract Date that brings another rate clears it, and one that moves no share does not", async () => {
            const { sorId, releaseId, lineId } = await open({ contract_date: "2026-02-10" })
            await done(answer("checkByTwo", lineId))
            await sql().query("alter table public.sales_opportunities disable trigger sor_lock_contract_date")
            try {
                await update(sorId, { contract_date: "2026-02-28" })
                await save(sorId, { support_sales_1_id: ids.support }) // no share in an SSP
                await save(sorId, { project_title: "Another name" })
                expect(await cleared(releaseId)).toEqual([])
                expect((await lineRow(lineId)).approved_by).toBe(ids.checkByTwo)
                // The Pool Rate changes on 1 March.
                await update(sorId, { contract_date: "2026-03-01" })
                expect((await cleared(releaseId)).map((e) => e.reason)).toEqual(["The SOR was changed."])
                expect((await lineRow(lineId)).approved_at).toBeNull()
            } finally {
                await sql().query("alter table public.sales_opportunities enable trigger sor_lock_contract_date")
            }
        })

        it("an Approved release keeps its copy", async () => {
            const { sorId, releaseId, lineId } = await open()
            await done(answer("checkByTwo", lineId))
            await approveWholeRelease(releaseId)
            const before = await lineRow(lineId)
            await save(sorId, { expected_value: 999000, deal_owner_id: ids.support })
            expect(await lineRow(lineId)).toEqual(before)
        })
    })

    it("records the Management Approval, and keeps it when the approval is taken back with a reason", async () => {
        const { sorId, releaseId, lineId } = await open()
        expect((await management(sorId)).done).toBe(false)
        await done(answer("checkByTwo", lineId))
        const given = await management(sorId)
        expect(given).toMatchObject({ done: true, canTick: false, by: { id: ids.checkByTwo } })
        expect(given.at).toBeTruthy()

        expect((await takeBack("checkByTwo", lineId, " ")).error?.code).toBe("22023")
        expect((await takeBack("finance", lineId)).error?.code).toBe("42501")
        await done(takeBack("superAdmin", lineId, "Checked the wrong one"))

        expect((await lineRow(lineId)).approved_figures).toBeNull()
        const cleared = await management(sorId, "finance")
        expect(cleared.done).toBe(false)
        expect(cleared.history).toHaveLength(1)
        // Anyone else who can open the SOR gets who and when, not what Management typed.
        for (const key of ["dealOwner", "hr", "head"]) {
            const seen = (await management(sorId, key)).history[0]
            expect(seen, key).toMatchObject({ by: { id: ids.checkByTwo }, undoneBy: { id: ids.superAdmin }, reason: null })
            expect(seen.undoneAt, key).toBeTruthy()
        }
        expect(cleared.history[0]).toMatchObject({ reason: "Checked the wrong one", by: { id: ids.checkByTwo }, undoneBy: { id: ids.superAdmin } })
        expect((await answersOf(lineId))[0]).toMatchObject({ cleared_reason: "Checked the wrong one", cleared_by: ids.superAdmin })
        expect((await shownLine(releaseId, lineId)).history.map((h) => h.action)).toEqual(["joined", "approved", "approval_cleared"])
        await done(answer("checkByTwo", lineId))
    })

    it("clears the approval with the reason when a tick is undone or the SOR leaves the Draft, and asks again", async () => {
        const { sorId, releaseId, lineId } = await open()
        await done(answer("checkByTwo", lineId))
        await done(undo("finance_validation", sorId, "Numbers were wrong"))

        expect(await lineRow(lineId)).toMatchObject({ status: "removed", approved_at: null, approved_figures: null })
        expect(await approvalState(lineId)).toBe("cancelled")
        expect((await answersOf(lineId))[0].cleared_reason).toBe("Numbers were wrong")
        expect((await management(sorId, "finance")).history[0].reason).toBe("Numbers were wrong")
        const seen = await done(call("dealOwner", "commission_sor_conditions", { p_opportunity_id: sorId }))
        expect(seen.conditions.find((c) => c.key === "management_approval").history[0].reason).toBeNull()
        // The tick's own undo reason stays.
        expect(seen.conditions.find((c) => c.key === "finance_validation").history[0].reason).toBe("Numbers were wrong")
        expect((await answer("checkByTwo", lineId)).error).not.toBeNull()

        const asked = (await bells(lineId, "checkByTwo")).length
        await done(tick("finance_validation", sorId))
        expect(await approvalState(lineId)).toBe("waiting")
        expect(await bells(lineId, "checkByTwo")).toHaveLength(asked + 1)

        await done(answer("checkByTwo", lineId))
        await update(sorId, { is_deleted: true })
        expect(await lineRow(lineId)).toMatchObject({ status: "removed", approved_figures: null })
        const events = await ok(svc().from("commission_release_events").select("*").eq("release_id", releaseId).eq("action", "approval_cleared").order("created_at"), "events")
        expect(events.map((e) => e.reason)).toEqual(["Numbers were wrong", "The SOR was changed."])
    })

    it("puts no amount in the card, the notices or the answer", async () => {
        const { sorId, lineId } = await open()
        await done(answer("checkByTwo", lineId))
        const waiting = await open()
        const rows = await done(call("checkByTwo", "approval_waiting_for_me", { p_type: TYPE }))
        const notices = await ok(svc().from("notifications").select("title, message").in("reference_id", [lineId, waiting.lineId]), "notices")
        const served = JSON.stringify([rows, notices, await management(sorId),
            await done(call("checkByTwo", "approval_for_record", { p_type: TYPE, p_record: lineId }))])
        expect(rows.map((r) => r.record_id)).toContain(waiting.lineId)
        expect(notices.length).toBeGreaterThan(0)
        for (const amount of ["125000", "125,000", "1026", "1,026", "102678", "₱"]) expect(served).not.toContain(amount)
    })

    it("approves the release only when no line is waiting", async () => {
        const first = await open()
        const second = await open()
        await setFinalApprovers("ipasSigner", "warehouse")
        await done(answer("checkByTwo", first.lineId))
        const early = await finalYes("ipasSigner", first.releaseId)
        expect(early.error?.message).toMatch(/still waiting: 1/)

        await done(takeBack("checkByTwo", first.lineId))
        await done(aside(first.lineId, "held_back"))
        await done(aside(second.lineId, "paid_outside"))
        await approveWholeRelease(first.releaseId)
    })

    it("closes a release on which nobody gets an amount, so it can be marked Released and the next one made", async () => {
        for (const how of ["held_back", "paid_outside", null]) {
            await clearReleases()
            await sql().query("delete from public.commission_release_conditions")
            const releaseId = how ? (await open()).releaseId : await draft()
            if (how) await done(aside((await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).single(), "line")).id, how))
            await approveWholeRelease(releaseId)
            await done(call("finance", "commission_mark_released", { p_release_id: releaseId, p_reference: "None", p_released_on: "2026-05-15" }))
            expect(await ok(svc().from("notifications").select("id").eq("reference_id", releaseId).eq("type", "COMMISSION_RELEASED"), "notices")).toHaveLength(0)
            await done(call("superAdmin", "commission_create_release", { p_kind: "november", p_year: 2090 }))
        }
    })

    it("takes an approval back only from someone still on the list, or a Super Admin", async () => {
        const { lineId } = await open()
        await done(answer("checkByTwo", lineId))
        await ok(svc().from("ipas_signer_lists").delete().eq("list_key", LIST).eq("employee_id", ids.checkByTwo), "off the list")
        try {
            expect((await takeBack("checkByTwo", lineId)).error?.code).toBe("42501")
            expect((await lineRow(lineId)).approved_by).toBe(ids.checkByTwo)
            await done(takeBack("superAdmin", lineId))
        } finally {
            await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "back on the list")
        }
    })

    it("approves only the figures the approver saw", async () => {
        const { sorId, releaseId, lineId } = await open()
        const seen = (await shownLine(releaseId, lineId)).fingerprint
        expect(seen).toBeTruthy()
        await update(sorId, { expected_value: 250000 })

        const stale = await answer("checkByTwo", lineId, { p_detail: { fingerprint: seen } })
        expect(stale.error?.code).toBe("AP409")
        expect(stale.error?.message).toMatch(/figures changed/i)
        expect((await lineRow(lineId)).approved_at).toBeNull()

        const now = (await shownLine(releaseId, lineId)).fingerprint
        expect(now).not.toBe(seen)
        await done(answer("checkByTwo", lineId, { p_detail: { fingerprint: now } }))
        expect((await lineRow(lineId)).approved_figures.contractValue).toBe(250000)
        expect((await shownLine(releaseId, lineId)).fingerprint).toBeUndefined()

        // An answer that carries none is taken as before.
        await done(takeBack("checkByTwo", lineId))
        await done(answer("checkByTwo", lineId))
    })

    it("locks an Approved release: lines, adjustments and Release Conditions", async () => {
        const approved = await open()
        const held = await open()
        const { releaseId, lineId, sorId } = approved
        await done(adjust(lineId, 10))
        await done(answer("checkByTwo", lineId))
        await done(aside(held.lineId, "held_back"))
        await approveWholeRelease(releaseId)

        const header = await done(call("finance", "commission_release", { p_release_id: releaseId }))
        expect(header).toMatchObject({ status: "approved", approvedBy: { id: ids.warehouse }, waitingCount: 0, approvedCount: 1 })
        const before = figuresOf(await shownLine(releaseId, lineId))

        expect((await takeBack("superAdmin", lineId)).error?.message).toMatch(/Approved/)
        expect((await adjust(lineId)).error?.code).toBe("AP409")
        expect((await aside(lineId, "held_back")).error?.code).toBe("AP409")
        for (const condition of TICKS) {
            expect((await undo(condition, sorId)).error?.message, condition).toMatch(/Approved Commission Release/)
        }

        // In the database itself, whoever writes.
        const refused = async (query) => expect((await query).error?.code).toBe("AP409")
        await refused(svc().from("commission_release_lines").update({ reason: "x" }).eq("id", lineId))
        await refused(svc().from("commission_release_lines").delete().eq("id", lineId))
        await refused(svc().from("commission_release_lines").insert({ release_id: releaseId, opportunity_id: held.sorId, status: "removed" }))
        await refused(svc().from("commission_release_adjustments").update({ percent: 99 }).eq("line_id", lineId))
        await refused(svc().from("commission_release_adjustments").delete().eq("line_id", lineId))
        await refused(svc().from("commission_release_conditions").delete().eq("opportunity_id", sorId))
        await refused(svc().from("commission_releases").update({ status: "draft" }).eq("id", releaseId))

        // An ordinary SOR save is never blocked, and no longer removes the line.
        await update(sorId, { expected_value: 1, is_deleted: true })
        expect(figuresOf(await shownLine(releaseId, lineId))).toEqual(before)
        expect((await management(sorId, "superAdmin")).done).toBe(true)
        await update(sorId, { is_deleted: false })

        // A held-back SOR and one that became ready afterwards go to the next Draft.
        const late = await readySor()
        const nextId = await draft()
        const next = await done(call("superAdmin", "commission_release", { p_release_id: nextId }))
        expect(next.lines.map((l) => l.opportunityId).sort()).toEqual([held.sorId, late].sort())
    })

    it("tells only the full view which release a line is on", async () => {
        const { releaseId, lineId } = await open()
        expect(await done(call("finance", "commission_line_release", { p_line_id: lineId }))).toBe(releaseId)
        expect((await call("dealOwner", "commission_line_release", { p_line_id: lineId })).error?.code).toBe("42501")
    })
})
