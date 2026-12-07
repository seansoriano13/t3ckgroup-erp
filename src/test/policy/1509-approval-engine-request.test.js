/**
 * The approval engine on Request approval (#1509, spec #1508, ADR 0057): the shared contract suite
 * with this type's fixture, plus the checks only this type has.
 * 20270101100000_1509_approval_engine.sql
 */
import { describe, it, expect, afterAll } from "vitest"
import { clientFor, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const item = { name: `${MARKER} Cable`, quantity: 1, unit: "pcs", description: "" }
const created = []

const open = async (who = "ordinary") => {
    const { data, error } = await rpc(who, "purchase_request_open", { p_title: `${MARKER} Engine`, p_items: [item] })
    if (error) throw new Error(`purchase_request_open: ${error.message}`)
    created.push(data)
    return data
}
const row = async (id) => (await svc().from("purchase_requests").select("*").eq("id", id).single()).data
const setApprovers = async (...people) => {
    await svc().from("ipas_signer_lists").delete().eq("list_key", "request_approvers")
    if (people.length) {
        const { error } = await svc().from("ipas_signer_lists").insert(people.map((p) => ({ list_key: "request_approvers", employee_id: p })))
        if (error) throw error
    }
}
const bells = async (id, type, recipient) =>
    (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", type).eq("recipient_id", recipient)).data

runApprovalContract({
    typeKey: "request_approval",
    stepKey: "approve",
    yes: "approved",
    no: "declined",
    asked: "ipasSigner",
    notAsked: "ordinary",
    cannotRead: "outsider",
    canChange: true,
    setup: () => setApprovers(ids.ipasSigner),
    teardown: async () => {
        await setApprovers()
        await svc().from("purchase_requests").delete().in("id", created)
    },
    open: () => open(),
    fields: async (id) => {
        const r = await row(id)
        return { state: r.approval_state, by: r.approval_by, reason: r.approval_reason }
    },
    breakApply: (id) => svc().from("purchase_requests").update({ approval_state: null }).eq("id", id),
    bells: (id, who) => bells(id, "PURCHASE_REQUEST_APPROVAL_NEEDED", ids[who]),
    oldPath: (id, who, answer, reason = null) =>
        rpc(who, "purchase_request_answer_approval", { p_request_id: id, p_answer: answer, p_reason: reason }),
    oldFieldWrite: async (id, answer) => {
        const { error } = await svc().from("purchase_requests")
            .update({ approval_state: answer, approval_by: ids.ipasSigner, approval_at: new Date().toISOString() }).eq("id", id)
        if (error) throw error
    },
})

describe("Request approval through the engine", () => {
    afterAll(async () => {
        await setMode("request_approval", "off")
        await purgeEngine("request_approval")
        await svc().from("purchase_requests").delete().in("id", created)
        await setApprovers()
    })

    it("the daily check ignores a request soft-deleted while it waited, and sees it again when restored", async () => {
        await setApprovers(ids.ipasSigner)
        await setMode("request_approval", "live")
        const id = await open()
        const rows = async () => (await svc().rpc("approval_agreement_check", { p_type: "request_approval" })).data.filter((r) => r.record_id === id)
        expect(await rows()).toEqual([])
        await svc().from("purchase_requests").update({ deleted_at: new Date().toISOString() }).eq("id", id)
        expect(await rows()).toEqual([]) // no "extra: waiting / nothing waits"
        // Restored: checked as usual again, so a real difference shows.
        await svc().from("purchase_requests").update({ deleted_at: null }).eq("id", id)
        expect(await rows()).toEqual([])
        await svc().from("approvals").update({ state: "approved", closed_at: new Date().toISOString() }).eq("record_id", id)
        expect((await rows()).map((r) => r.kind)).toContain("state")
    })

    it("opens an approved Approval, with no bell, when an approver opens the request", async () => {
        await setApprovers(ids.ipasSigner)
        await setMode("request_approval", "live")
        const id = await open("ipasSigner")
        const { data: a } = await svc().from("approvals").select("state").eq("record_id", id)
        expect(a).toEqual([{ state: "approved" }])
        expect(await bells(id, "PURCHASE_REQUEST_APPROVAL_NEEDED", ids.ipasSigner)).toHaveLength(0)
    })

    it("tells the approver once, not twice, when a request opens", async () => {
        await setApprovers(ids.ipasSigner)
        await setMode("request_approval", "live")
        const id = await open()
        const { data } = await svc().from("notifications").select("id").eq("reference_id", id).like("type", "%_NEEDED").eq("recipient_id", ids.ipasSigner)
        expect(data).toHaveLength(1)
    })

    it("fills in a request that was waiting before the switch, once, when the type goes Live", async () => {
        await setApprovers(ids.ipasSigner)
        await setMode("request_approval", "off")
        const id = await open()
        await setMode("request_approval", "live")
        await setMode("request_approval", "off")
        await setMode("request_approval", "live")
        const { data: a } = await svc().from("approvals").select("state").eq("record_id", id)
        expect(a).toEqual([{ state: "waiting" }])
        expect((await rpc("ipasSigner", "approval_answer", { p_type: "request_approval", p_record: id, p_step: "approve", p_answer: "approved" })).error).toBeNull()
        expect((await row(id)).approval_state).toBe("approved")
    })

    it("keeps buying open: a decline only warns", async () => {
        await setApprovers(ids.ipasSigner)
        await setMode("request_approval", "live")
        const { data: t } = await svc().from("approval_types").select("no_blocks").eq("key", "request_approval").single()
        expect(t.no_blocks).toBe(false)
    })

    it("lists in the Approval Center queue through the engine, and drops a deleted request", async () => {
        await setApprovers(ids.ipasSigner)
        await setMode("request_approval", "live")
        const id = await open()
        let { data } = await rpc("ipasSigner", "purchase_request_approval_queue", {})
        expect(data.map((r) => r.id)).toContain(id)
        await svc().from("purchase_requests").update({ deleted_at: new Date().toISOString() }).eq("id", id)
        ;({ data } = await rpc("ipasSigner", "purchase_request_approval_queue", {}))
        expect(data.map((r) => r.id)).not.toContain(id)
    })

    it("lets nobody set the mode or read the engine's tables directly", async () => {
        const c = await clientFor("superAdmin")
        expect((await c.rpc("approval_set_mode", { p_type: "request_approval", p_mode: "live" })).error).not.toBeNull()
        expect((await c.from("approvals").select("id")).error).not.toBeNull()
        expect((await c.from("approval_answers").select("id")).error).not.toBeNull()
        expect((await c.from("approval_types").select("key")).data?.length).toBeGreaterThan(0)
    })
})
