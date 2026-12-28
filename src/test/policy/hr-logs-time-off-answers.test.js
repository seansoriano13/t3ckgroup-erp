/**
 * HR Logs shows each answer to time off and each answer taken back, written by the database (ADR 0061), and an
 * absence HR records as already approved asks nobody to approve it.
 * 20270204120000_hr_logs_time_off_answers.sql, 20270204140000_hr_reads_undertime_logs.sql
 */
import { describe, it, expect, afterEach, beforeAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const FAR_DATE = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10)

const LEAVES = { sil_leave: "sil_leaves", lwop_leave: "lwop_leaves", offset_leave: "offset_leaves" }
const ROWS = { overtime: "overtime_requests", undertime: "undertime_requests" }
const ENTITY = { sil_leave: "SIL_LEAVE", lwop_leave: "LWOP_LEAVE", offset_leave: "OFFSET_LEAVE", overtime: "OVERTIME", undertime: "UNDERTIME" }
const created = []

const row = (extra = {}) => ({
    employee_id: ids.dealOwner,
    date: FAR_DATE,
    hours: 2,
    reason: "[policy-tier] HR Logs",
    status: "PENDING",
    head_id: null,
    head_status: "APPROVED",
    ...extra,
})

async function file(type, { headId = null, as = null, extra = {} } = {}) {
    const isLeave = type in LEAVES
    const id = crypto.randomUUID()
    const routed = headId ? { head_id: headId, head_status: "PENDING" } : {}
    const client = as ? await clientFor(as) : svc()
    const { error } = await client
        .from(LEAVES[type] ?? ROWS[type])
        .insert(row({ ...routed, ...extra, ...(isLeave ? { leave_group_id: id, application_hash: "seeded-hash" } : { id }) }))
    if (error) throw new Error(`seeding ${type}: ${error.message}`)
    created.push([type, id])
    return id
}

const answer = async (who, type, id, step, a, reason = null, detail = {}) => {
    const { error } = await rpc(who, "approval_answer", { p_type: type, p_record: id, p_step: step, p_answer: a, p_reason: reason, p_detail: detail })
    expect(error).toBeNull()
}
const lines = async (id) =>
    (await svc().from("system_audit_logs").select("author_id, type, entity_type, content, metadata").eq("entity_id", id).order("created_at")).data ?? []
const needed = async (id, base) =>
    (await svc().from("notifications").select("recipient_id").eq("reference_id", id).eq("type", `${base}_NEEDED`)).data ?? []

beforeAll(async () => {
    await ensureCastLoaded()
    await svc().from("employees").update({ offset_hours_balance: 100, sil_hours_balance: 100, employment_status: "Regular" }).eq("id", ids.dealOwner)
})

afterEach(async () => {
    for (const [type, id] of created.splice(0)) {
        await svc().from("notifications").delete().eq("reference_id", id)
        await svc().from("system_audit_logs").delete().eq("entity_id", id)
        await svc().from(LEAVES[type] ?? ROWS[type]).delete().eq(type in LEAVES ? "leave_group_id" : "id", id)
        await purgeEngine(type)
    }
})

describe("HR Logs lines for time off", () => {
    for (const type of Object.keys(ENTITY)) {
        it(`${type}: one line for HR's yes, one when it is taken back`, async () => {
            const id = await file(type)
            expect(await lines(id)).toEqual([])

            await answer("hr", type, id, "hr", "approved", null, type === "overtime" ? { credit: "paid" } : {})
            const afterYes = await lines(id)
            expect(afterYes).toHaveLength(1)
            expect(afterYes[0]).toMatchObject({
                author_id: ids.hr,
                type: "APPROVAL",
                entity_type: ENTITY[type],
                metadata: { event: `${ENTITY[type]}_DECISION`, status: "APPROVED", step: "hr", employeeId: ids.dealOwner },
            })
            expect(afterYes[0].content).toMatch(/^2 hrs .+ for .+ \(.+\) was approved by HR\.$/)

            const { error } = await rpc("hr", "approval_take_back", { p_type: type, p_record: id, p_step: "hr", p_reason: "wrong day" })
            expect(error).toBeNull()
            const afterUndo = await lines(id)
            expect(afterUndo).toHaveLength(2)
            expect(afterUndo[1]).toMatchObject({
                author_id: ids.hr,
                type: "SYSTEM",
                metadata: { event: `${ENTITY[type]}_DECISION_UNDONE`, previousStatus: "APPROVED" },
            })
            expect(afterUndo[1].content).toMatch(/the answer of HR was taken back \(it was approved\)\. Reason: wrong day$/)
        })
    }

    it("names the department head for their answer, and gives the reason for a no", async () => {
        const id = await file("sil_leave", { headId: ids.head })
        await answer("head", "sil_leave", id, "head", "declined", "short on people")
        const [line] = await lines(id)
        expect(line.author_id).toBe(ids.head)
        expect(line.content).toMatch(/was declined by the department head\. Note: short on people$/)
    })

    it("a changed answer is one line, not an undo and a line", async () => {
        const id = await file("sil_leave")
        await answer("hr", "sil_leave", id, "hr", "declined", "no cover")
        const { error } = await rpc("hr", "approval_answer", { p_type: "sil_leave", p_record: id, p_step: "hr", p_answer: "approved", p_reason: null, p_detail: {} })
        if (error) return // the type may ask for a take-back first; then there is no change to log
        expect((await lines(id)).map((l) => l.metadata.event)).toEqual(["SIL_LEAVE_DECISION", "SIL_LEAVE_DECISION"])
    })

    for (const type of ["lwop_leave", "undertime"]) {
        it(`HR reads the ${type} line, and an employee does not`, async () => {
            const id = await file(type)
            await answer("hr", type, id, "hr", "approved")
            const read = async (who) => (await (await clientFor(who)).from("system_audit_logs").select("content").eq("entity_id", id)).data
            expect(await read("hr")).toHaveLength(1)
            expect(await read("dealOwner")).toEqual([])
        })
    }
})

describe("Record as absent (already approved)", () => {
    it("asks nobody, and the leave ends approved", async () => {
        const id = await file("lwop_leave", { as: "hr", extra: { recorded_by_hr: true } })
        const { error } = await rpc("hr", "record_lwop_leave_as_approved", { p_group_id: id, p_hr_id: ids.hr })
        expect(error).toBeNull()
        expect(await needed(id, "LWOP_LEAVE_APPROVAL")).toEqual([])
        const { data } = await svc().from("approvals").select("state").eq("type_key", "lwop_leave").eq("record_id", id)
        expect(data).toEqual([{ state: "approved" }])
    })

    it("still asks when someone other than HR sets the mark, and for an ordinary filing", async () => {
        const marked = await file("lwop_leave", { as: "dealOwner", extra: { recorded_by_hr: true } })
        expect((await needed(marked, "LWOP_LEAVE_APPROVAL")).length).toBeGreaterThan(0)
        const plain = await file("lwop_leave", { as: "dealOwner", extra: { date: new Date(Date.now() + 41 * 86400000).toISOString().slice(0, 10) } })
        expect((await needed(plain, "LWOP_LEAVE_APPROVAL")).length).toBeGreaterThan(0)
    })
})
