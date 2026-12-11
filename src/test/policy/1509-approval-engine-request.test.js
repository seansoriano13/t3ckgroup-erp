/**
 * The approval engine on Request approval (#1509, spec #1508, ADR 0057): the shared contract suite
 * with this type's fixture, plus the checks only this type has.
 * 20270101100000_1509_approval_engine.sql
 */
import { describe, it, expect, afterAll } from "vitest"
import { clientFor, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { purgeEngine, runApprovalContract } from "./support/approvalContract.js"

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
    // The old answer function was removed (#1529); a signed-in person has no other way to write the answer.
    oldPath: (id, who, answer, reason = null) =>
        rpc(who, "purchase_request_answer_approval", { p_request_id: id, p_answer: answer, p_reason: reason }),
    oldPathRefused: true,
    oldFieldWrite: async (id, answer) => {
        const { error } = await svc().from("purchase_requests")
            .update({ approval_state: answer, approval_by: ids.ipasSigner, approval_at: new Date().toISOString() }).eq("id", id)
        if (error) throw error
    },
})

describe("Request approval through the engine", () => {
    afterAll(async () => {
        await purgeEngine("request_approval")
        await svc().from("purchase_requests").delete().in("id", created)
        await setApprovers()
    })

    it("opens an approved Approval, with no bell, when an approver opens the request", async () => {
        await setApprovers(ids.ipasSigner)
        const id = await open("ipasSigner")
        const { data: a } = await svc().from("approvals").select("state").eq("record_id", id)
        expect(a).toEqual([{ state: "approved" }])
        expect(await bells(id, "PURCHASE_REQUEST_APPROVAL_NEEDED", ids.ipasSigner)).toHaveLength(0)
    })

    it("tells the approver once, not twice, when a request opens", async () => {
        await setApprovers(ids.ipasSigner)
        const id = await open()
        const { data } = await svc().from("notifications").select("id").eq("reference_id", id).like("type", "%_NEEDED").eq("recipient_id", ids.ipasSigner)
        expect(data).toHaveLength(1)
    })

    it("keeps buying open: a decline only warns", async () => {
        await setApprovers(ids.ipasSigner)
        const { data: t } = await svc().from("approval_types").select("no_blocks").eq("key", "request_approval").single()
        expect(t.no_blocks).toBe(false)
    })

    it("lists in the Approval Center through the engine, and drops a deleted request", async () => {
        await setApprovers(ids.ipasSigner)
        const id = await open()
        const listed = async () =>
            ((await rpc("ipasSigner", "approval_waiting_for_me", { p_type: "request_approval" })).data ?? []).map((r) => r.record_id)
        expect(await listed()).toContain(id)
        await svc().from("purchase_requests").update({ deleted_at: new Date().toISOString() }).eq("id", id)
        expect(await listed()).not.toContain(id)
    })

    it("has no mode switch left, and lets nobody read the engine's tables directly (#1529)", async () => {
        const c = await clientFor("superAdmin")
        expect((await c.rpc("approval_set_mode", { p_type: "request_approval", p_mode: "off" })).error).not.toBeNull()
        expect((await svc().rpc("approval_set_mode", { p_type: "request_approval", p_mode: "off" })).error).not.toBeNull()
        expect((await c.from("approvals").select("id")).error).not.toBeNull()
        expect((await c.from("approval_answers").select("id")).error).not.toBeNull()
        expect((await c.from("approval_types").select("key")).data?.length).toBeGreaterThan(0)
    })
})
