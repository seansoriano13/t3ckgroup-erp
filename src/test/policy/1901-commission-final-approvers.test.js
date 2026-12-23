/**
 * Both Commission Final Approvers approve a Commission Release (#1901, spec #1898).
 * 20270130120000_1901_commission_final_approvers.sql
 *
 * The shared Approval contract (support/approvalContract.js) is not run for this type: it expects one yes to
 * finish the record and several records waiting at once, while a release needs two people and only one Draft can
 * exist. Its points (who is asked, two answers at once, taking back, the operator's repair, no other way to
 * answer) are checked here by hand.
 *
 * ipasSigner decides first and warehouse is second: plain employees, so a pass can only be the list. checkByTwo
 * is on the Commission Management list; superAdmin is on neither.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const TYPE = "commission_release"
const LIST = "commission_final_approvers"
const FIRST = "ipasSigner"
const SECOND = "warehouse"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]

let restore
const made = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const refused = async (result, code, message) => {
    const { error } = await result
    expect(error?.code).toBe(code)
    if (message) expect(error.message).toMatch(message)
}
const undo = (condition, sorId) =>
    call("superAdmin", "commission_undo_condition", { p_opportunity_id: sorId, p_condition: condition, p_reason: "Wrong SOR" })

async function readySor() {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: "2026-02-10" }).eq("id", id), "sor")
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", {
            p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-03-05" : null,
        }))
    }
    return id
}
const newDraft = () => done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
const lineOf = async (sorId) =>
    (await ok(svc().from("commission_release_lines").select("id").eq("opportunity_id", sorId).single(), "line")).id
const approveLine = (lineId, key = "checkByTwo") =>
    call(key, "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" })
const takeLineBack = (lineId) =>
    call("checkByTwo", "approval_take_back", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_reason: "Wrong figures" })
const aside = (lineId, how = "held_back") => call("checkByTwo", "commission_set_line_aside", { p_line_id: lineId, p_how: how, p_reason: "Papers" })

/** A Draft whose `sors` lines are all approved: ready for the two. */
async function readyRelease({ sors = 1 } = {}) {
    const releaseId = await newDraft()
    const sorIds = []
    const lines = []
    for (let i = 0; i < sors; i++) {
        sorIds.push(await readySor())
        lines.push(await lineOf(sorIds[i]))
        await done(approveLine(lines[i]))
    }
    return { releaseId, sorIds, lines }
}

const yes = finalYes
const takeBack = (key, releaseId, reason = "Checked the wrong one") =>
    call(key, "approval_take_back", { p_type: TYPE, p_record: releaseId, p_step: "approve", p_reason: reason })
const row = (id) => ok(svc().from("commission_releases").select("*").eq("id", id).single(), "release")
const shown = async (releaseId, key = "finance") => done(call(key, "commission_release", { p_release_id: releaseId }))
const approvedBy = async (releaseId) =>
    (await shown(releaseId)).finalApproval.people.filter((p) => p.approved).map((p) => p.employee.id)
const approval = (releaseId) => ok(svc().from("approvals").select("*").eq("type_key", TYPE).eq("record_id", releaseId).maybeSingle(), "approval")
const events = async (releaseId) =>
    (await ok(svc().from("commission_release_events").select("*").eq("release_id", releaseId).order("created_at"), "events"))
        .filter((e) => ["final_approved", "final_approval_cleared", "release_approved"].includes(e.action))
const bells = async (releaseId, type, key) => {
    const rows = await ok(svc().from("notifications").select("recipient_id, title, message").eq("reference_id", releaseId).eq("type", `COMMISSION_RELEASE_APPROVAL_${type}`), "bells")
    return key ? rows.filter((r) => r.recipient_id === ids[key]).length : rows
}
const waitingFor = async (key, releaseId) =>
    (await done(call(key, "approval_waiting_for_me", { p_type: TYPE }))).some((r) => r.record_id === releaseId)

const setList = (people, key = "superAdmin") => call(key, "ipas_set_signer_list", { p_list_key: LIST, p_employee_ids: people.map((k) => (k ? ids[k] : null)) })
const listNow = async () => {
    const rows = await ok(svc().from("ipas_signer_lists").select("employee_id, place").eq("list_key", LIST).order("place"), "list")
    return Object.fromEntries(rows.map((r) => [r.place, r.employee_id]))
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await ok(svc().from("ipas_signer_lists").insert({ list_key: "commission_management", employee_id: ids.checkByTwo }), "management")
})
beforeEach(async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
    await setFinalApprovers(FIRST, SECOND)
})
afterAll(async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
    await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", "commission_management")
    await restore()
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("the Commission Final Approvers list", () => {
    it("is changed by a Super Admin only", async () => {
        for (const key of ["hr", "finance", "checkByTwo", FIRST]) await refused(setList(["head", "hr"], key), "42501")
        expect(await listNow()).toEqual({ 1: ids[FIRST], 2: ids[SECOND] })
    })

    it("holds two different, active people at most", async () => {
        await refused(setList([FIRST, SECOND, "head"]), "22023", /Only two people/)
        await refused(setList(["head", "head"]), "22023", /two different people/)
        await refused(setList(["deleted", SECOND]), "22023", /not an active employee/)
        expect(await listNow()).toEqual({ 1: ids[FIRST], 2: ids[SECOND] })
    })

    it("keeps who decides first and who is second, however it is edited, with history", async () => {
        await sql().query("alter table public.ipas_signer_list_log disable trigger user")
        await svc().from("ipas_signer_list_log").delete().eq("list_key", LIST)
        await sql().query("alter table public.ipas_signer_list_log enable trigger user")

        await done(setList([null, SECOND]))
        expect(await listNow()).toEqual({ 2: ids[SECOND] })
        await done(setList(["head", SECOND]))
        await done(setList([SECOND, "head"]))
        expect(await listNow()).toEqual({ 1: ids[SECOND], 2: ids.head })
        // The same list again changes nothing and leaves no history.
        await done(setList([SECOND, "head"]))

        const { data: log } = await (await clientFor("superAdmin")).from("ipas_signer_list_log")
            .select("employee_id, action, place, actor_id").eq("list_key", LIST).order("created_at").order("place")
        expect(log.map((l) => [l.employee_id, l.action, l.place])).toEqual([
            [ids[FIRST], "removed", 1],
            [ids.head, "added", 1],
            [ids[SECOND], "moved", 1],
            [ids.head, "moved", 2],
        ])
        expect(new Set(log.map((l) => l.actor_id))).toEqual(new Set([ids.superAdmin]))
    })

    it("answers who is at a place, and never counts a deleted employee", async () => {
        const at = async (place) => (await sql().query("select public._commission_final_approver($1) as id", [place])).rows[0].id
        const isOne = async (key) => (await sql().query("select public._commission_is_final_approver($1) as is_one", [ids[key]])).rows[0].is_one
        expect([await at(1), await at(2), await at(3)]).toEqual([ids[FIRST], ids[SECOND], null])
        expect([await isOne(FIRST), await isOne("superAdmin")]).toEqual([true, false])
        await ok(svc().from("employees").update({ is_deleted: true }).eq("id", ids[SECOND]), "delete")
        try {
            expect(await at(2)).toBeNull()
            expect(await isOne(SECOND)).toBe(false)
        } finally {
            await ok(svc().from("employees").update({ is_deleted: false }).eq("id", ids[SECOND]), "undelete")
        }
    })

    it("lets them read every commission figure, and gives no other right", async () => {
        const { releaseId, lines } = await readyRelease()
        for (const key of [FIRST, SECOND]) {
            expect(await done(call(key, "commission_full_view")), key).toBe(true)
            expect((await shown(releaseId, key)).lines[0].contractValue, key).toBe(125000)
            expect((await shown(releaseId, key)).canManage, key).toBe(false)
            expect(await done(call(key, "ipas_can_read")), key).toBe(false)
            expect(await done(call(key, "ipas_can_post")), key).toBe(false)
            expect((await sql().query("select public._ipas_employee_can_read($1) as reads", [ids[key]])).rows[0].reads, key).toBe(false)
            await refused(call(key, "commission_set_line_aside", { p_line_id: lines[0], p_how: "held_back", p_reason: "x" }), "42501")
            await refused(approveLine(lines[0], key), "42501")
            await refused(call(key, "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK", p_released_on: "2026-05-15" }), "42501")
        }
        expect(await done(call("ordinary", "commission_full_view"))).toBe(false)
    })
})

describe("approving a whole release", () => {
    it.each([[FIRST, SECOND], [SECOND, FIRST]])("needs both, in any order (%s, then %s)", async (one, two) => {
        const { releaseId, lines } = await readyRelease()
        const view = await done(yes(one, releaseId))
        expect(view).toMatchObject({ state: "waiting", can_answer: false, progress: { have: 1, needed: 2 } })
        expect(await row(releaseId)).toMatchObject({ status: "draft", approved_by: null, approved_at: null })
        expect(await approvedBy(releaseId)).toEqual([ids[one]])

        await done(yes(two, releaseId))
        expect(await row(releaseId)).toMatchObject({ status: "approved", approved_by: ids[two] })
        expect((await row(releaseId)).approved_at).toBeTruthy()
        expect((await approval(releaseId)).state).toBe("approved")
        await refused(takeLineBack(lines[0]), "AP409", /Approved/)
        await refused(yes(one, releaseId), "AP409", /already Approved/)

        const { finalApproval } = await shown(releaseId)
        expect(finalApproval.people.map((p) => [p.place, p.employee.id, p.approved])).toEqual([[1, ids[FIRST], true], [2, ids[SECOND], true]])
        expect(finalApproval).toMatchObject({ canAnswer: false, canTakeBack: false })
        expect((await events(releaseId)).map((e) => [e.action, e.actor_id])).toEqual([
            ["final_approved", ids[one]], ["final_approved", ids[two]], ["release_approved", ids[two]],
        ])
        // Who approved is kept, whoever is on the list later.
        await done(setList(["head", "hr"]))
        expect((await approvedBy(releaseId)).sort()).toEqual([ids[FIRST], ids[SECOND]].sort())
    })

    it("never counts one person twice, even when they click twice at once", async () => {
        const { releaseId } = await readyRelease()
        const clicks = await Promise.all([yes(FIRST, releaseId), yes(FIRST, releaseId)])
        expect(clicks.filter((c) => !c.error)).toHaveLength(1)
        await refused(yes(FIRST, releaseId), "42501", /already approved/)
        expect((await row(releaseId)).status).toBe("draft")
        expect((await events(releaseId)).map((e) => e.action)).toEqual(["final_approved"])
    })

    it("takes both answers when they come at the same moment", async () => {
        const { releaseId } = await readyRelease()
        for (const result of await Promise.all([yes(FIRST, releaseId), yes(SECOND, releaseId)])) expect(result.error).toBeNull()
        expect((await row(releaseId)).status).toBe("approved")
    })

    it("refuses everyone else, a Super Admin and the Commission Management list included", async () => {
        const { releaseId } = await readyRelease()
        for (const key of ["superAdmin", "checkByTwo", "finance", "hr", "head", "dealOwner", "ordinary"]) {
            await refused(yes(key, releaseId), "42501", /not asked/)
            expect(await waitingFor(key, releaseId), key).toBe(false)
        }
        await done(yes(FIRST, releaseId))
        await refused(yes("superAdmin", releaseId), "42501")
        expect((await row(releaseId)).status).toBe("draft")
        // The Commission Management list and Finance read where it stands; a normal employee reads nothing.
        const view = await done(call("checkByTwo", "approval_for_record", { p_type: TYPE, p_record: releaseId }))
        expect(view).toMatchObject({ state: "waiting", can_answer: false })
        expect(await done(call("ordinary", "approval_for_record", { p_type: TYPE, p_record: releaseId }))).toBeNull()
        expect((await shown(releaseId, "superAdmin")).finalApproval).toMatchObject({ canAnswer: false, canTakeBack: false })
    })

    it("refuses while a line is waiting, and does not ask yet", async () => {
        const { releaseId } = await readyRelease()
        const sorId = await readySor()
        await refused(yes(FIRST, releaseId), "22023", /still waiting: 1/)
        expect((await approval(releaseId)).state).toBe("cancelled")
        expect(await waitingFor(FIRST, releaseId)).toBe(false)
        expect((await shown(releaseId, FIRST)).finalApproval.canAnswer).toBe(false)
        await done(approveLine(await lineOf(sorId)))
        expect((await shown(releaseId, FIRST)).finalApproval.canAnswer).toBe(true)
        await done(yes(FIRST, releaseId))
    })

    it.each([[FIRST, null], [null, SECOND], [null, null]])("with only (%s, %s) on the list, says what to set", async (first, second) => {
        const { releaseId } = await readyRelease()
        await setFinalApprovers(first, second)
        for (const key of [first, second, "superAdmin", "checkByTwo"].filter(Boolean)) {
            await refused(yes(key, releaseId), "22023", /two Commission Final Approvers.*Settings > Approvers/)
        }
        await refused(yes("ordinary", releaseId), "42501")
        const { finalApproval } = await shown(releaseId, first ?? second ?? "finance")
        expect(finalApproval.canAnswer).toBe(false)
        expect(finalApproval.people.map((p) => p.employee?.id ?? null)).toEqual([first && ids[first], second && ids[second]])
    })

    it("does not count a Final Approver who was deleted", async () => {
        const { releaseId } = await readyRelease()
        await done(yes(FIRST, releaseId))
        await ok(svc().from("employees").update({ is_deleted: true }).eq("id", ids[FIRST]), "delete")
        try {
            await refused(yes(SECOND, releaseId), "22023", /People set: 1/)
            expect((await row(releaseId)).status).toBe("draft")
        } finally {
            await ok(svc().from("employees").update({ is_deleted: false }).eq("id", ids[FIRST]), "undelete")
        }
    })

    it("approves only the release the person saw", async () => {
        const { releaseId } = await readyRelease()
        const { fingerprint } = (await shown(releaseId, FIRST)).finalApproval
        await done(approveLine(await lineOf(await readySor())))
        await refused(yes(FIRST, releaseId, { fingerprint }), "AP409", /changed since you looked/)
        await done(yes(FIRST, releaseId, { fingerprint: (await shown(releaseId, FIRST)).finalApproval.fingerprint }))
    })

    it("can close a Draft that has no lines, without asking anyone to", async () => {
        const releaseId = await newDraft()
        expect(await bells(releaseId, "NEEDED")).toEqual([])
        expect(await waitingFor(FIRST, releaseId)).toBe(false)
        await done(yes(SECOND, releaseId))
        await done(yes(FIRST, releaseId))
        expect((await row(releaseId)).status).toBe("approved")
    })

    it("cannot be approved any other way", async () => {
        const { releaseId } = await readyRelease()
        await done(yes(FIRST, releaseId))
        expect((await call("superAdmin", "commission_approve_release", { p_release_id: releaseId })).error?.code).toBe("PGRST202")
        for (const key of ["superAdmin", SECOND]) {
            const direct = await (await clientFor(key)).from("commission_releases").update({ status: "approved" }).eq("id", releaseId).select()
            expect(direct.data?.length ?? 0, key).toBe(0)
            expect((await call(key, "_commission_release_finalise", { p_release_id: releaseId, p_actor: ids[key] })).error, key).not.toBeNull()
        }
        expect((await row(releaseId)).status).toBe("draft")
        // An operator's repair is followed.
        await ok(svc().from("commission_releases").update({ status: "approved", approved_by: ids[FIRST], approved_at: new Date().toISOString() }).eq("id", releaseId), "repair")
        expect((await approval(releaseId)).state).toBe("approved")
    })
})

describe("taking an approval back", () => {
    it("is only for the person who gave it, with a reason, until both have approved", async () => {
        const { releaseId } = await readyRelease()
        await refused(takeBack(FIRST, releaseId), "42501")
        await done(yes(FIRST, releaseId))
        expect((await shown(releaseId, FIRST)).finalApproval).toMatchObject({ canAnswer: false, canTakeBack: true })
        for (const key of [SECOND, "superAdmin", "checkByTwo", "ordinary"]) await refused(takeBack(key, releaseId), "42501")
        await refused(takeBack(FIRST, releaseId, "  "), "22023", /reason/)

        await done(takeBack(FIRST, releaseId, "Wrong release"))
        expect(await approvedBy(releaseId)).toEqual([])
        const cleared = (await events(releaseId)).at(-1)
        expect(cleared).toMatchObject({ action: "final_approval_cleared", reason: "Wrong release", actor_id: ids[FIRST], detail: { approvedBy: ids[FIRST] } })

        // It no longer counts: the other person's yes is the first again.
        await done(yes(SECOND, releaseId))
        expect((await row(releaseId)).status).toBe("draft")
        await done(yes(FIRST, releaseId))
        for (const key of [FIRST, SECOND, "superAdmin"]) await refused(takeBack(key, releaseId), "AP409", /no longer be taken back/)
        expect((await row(releaseId)).status).toBe("approved")
    })
})

describe("a release that changes after the first approval", () => {
    // What changes, whether a line then waits, and how it gets ready again.
    it.each([
        ["a line joins", async () => approveLine(await lineOf(await readySor()))],
        ["a line leaves", ({ sorIds }) => undo("hr_clearance", sorIds[0])],
        ["a line's approval is taken back", async ({ lines }) => { await done(takeLineBack(lines[0])); return approveLine(lines[0]) }],
        ["a line is held back", async ({ lines }) => { await done(takeLineBack(lines[0])); return aside(lines[0]) }],
        ["a line is adjusted", async ({ lines }) => {
            await done(takeLineBack(lines[0]))
            await done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lines[0], p_employee_id: ids.dealOwner, p_percent: 40, p_reason: "Quota" }))
            return approveLine(lines[0])
        }],
        ["its dates move", ({ releaseId }) => svc().from("commission_releases").update({ coverage_end: "2026-04-30" }).eq("id", releaseId)],
    ])("no longer has it when %s, and asks both again", async (_what, change) => {
        const release = await readyRelease({ sors: 2 })
        const { releaseId } = release
        await done(yes(FIRST, releaseId))
        expect(await bells(releaseId, "NEEDED", FIRST)).toBe(2)
        await done(change(release))

        expect(await approvedBy(releaseId)).toEqual([])
        const last = (await events(releaseId)).at(-1)
        expect(last.action).toBe("final_approval_cleared")
        expect(last.detail).toMatchObject({ approvedBy: ids[FIRST], name: "IPAS Signer" })
        expect(last.reason).toMatch(/changed/)
        expect((await approval(releaseId)).state).toBe("waiting")
        for (const key of [FIRST, SECOND]) expect(await bells(releaseId, "NEEDED", key), key).toBe(3)

        await done(yes(SECOND, releaseId))
        expect((await row(releaseId)).status).toBe("draft")
        await done(yes(FIRST, releaseId))
        expect((await row(releaseId)).status).toBe("approved")
    })

    it("keeps it when nothing on the release changes", async () => {
        const { releaseId, sorIds } = await readyRelease()
        await done(yes(FIRST, releaseId))
        await ok(svc().from("sales_opportunities").update({ project_title: "Renamed" }).eq("id", sorIds[0]), "rename")
        await sql().query("update public.commission_releases set coverage_end = coverage_end where id = $1", [releaseId])
        expect(await approvedBy(releaseId)).toEqual([ids[FIRST]])
    })

    it("drops the approval of someone who leaves the list, and asks who takes their place", async () => {
        const { releaseId } = await readyRelease()
        await done(yes(FIRST, releaseId))
        // Changing places is not leaving.
        await done(setList([SECOND, FIRST]))
        expect(await approvedBy(releaseId)).toEqual([ids[FIRST]])

        await done(setList([SECOND, "head"]))
        expect(await approvedBy(releaseId)).toEqual([])
        expect((await events(releaseId)).at(-1)).toMatchObject({ reason: "No longer a Commission Final Approver.", actor_id: ids.superAdmin })
        expect(await bells(releaseId, "NEEDED", "head")).toBe(1)
        await refused(yes(FIRST, releaseId), "42501")
        await done(yes(SECOND, releaseId))
        await done(yes("head", releaseId))
        expect((await row(releaseId)).status).toBe("approved")
    })
})

describe("who is told", () => {
    it("tells both once, when the last line is approved, and Finance when it is Approved", async () => {
        const releaseId = await newDraft()
        const lines = [await lineOf(await readySor()), await lineOf(await readySor())]
        await done(approveLine(lines[0]))
        expect(await bells(releaseId, "NEEDED")).toEqual([])
        await done(approveLine(lines[1]))
        expect((await bells(releaseId, "NEEDED")).map((b) => b.recipient_id).sort()).toEqual([ids[FIRST], ids[SECOND]].sort())
        for (const key of [FIRST, SECOND]) expect(await waitingFor(key, releaseId), key).toBe(true)

        await done(yes(FIRST, releaseId))
        expect(await waitingFor(FIRST, releaseId)).toBe(false)
        expect(await waitingFor(SECOND, releaseId)).toBe(true)
        expect(await bells(releaseId, "ANSWERED")).toEqual([])
        await done(yes(SECOND, releaseId))
        const told = await bells(releaseId, "ANSWERED")
        // Whoever may mark it Released: Finance access, and a Super Admin.
        for (const key of ["finance", "superAdmin"]) expect(told.filter((b) => b.recipient_id === ids[key]), key).toHaveLength(1)
        for (const key of ["checkByTwo", "hr", "ordinary", FIRST]) expect(told.filter((b) => b.recipient_id === ids[key]), key).toHaveLength(0)

        const served = JSON.stringify([told, await bells(releaseId, "NEEDED")])
        for (const amount of ["125000", "125,000", "1026", "1,026", "₱"]) expect(served).not.toContain(amount)
    })

    it("still asks when the last two lines are approved at the same moment, or in one go", async () => {
        const releaseId = await newDraft()
        const lines = [await lineOf(await readySor()), await lineOf(await readySor())]
        await Promise.all([done(approveLine(lines[0])), done(approveLine(lines[1], "superAdmin"))])
        expect(await bells(releaseId, "NEEDED", FIRST)).toBe(1)

        for (const lineId of lines) await done(takeLineBack(lineId))
        const items = lines.map((record) => ({ record, step: "approve", answer: "approved" }))
        await done(call("checkByTwo", "approval_answer_many", { p_type: "commission_line", p_items: items }))
        expect(await bells(releaseId, "NEEDED", FIRST)).toBe(2)
    })
})
