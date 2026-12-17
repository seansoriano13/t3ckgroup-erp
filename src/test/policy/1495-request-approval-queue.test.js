/**
 * Request approval, the Approval Center tab (#1495, spec #1493): who is asked when a request opens, and
 * who reads the waiting list. `ipasSigner` is the Request approver; `ordinary` opens requests; `outsider`
 * is not on the list. 20261231090000_1495_request_approval_queue.sql
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const item = { name: `${MARKER} Cable`, quantity: 1, unit: "pcs", description: "" }
const created = []

const open = async (who = "ordinary") => {
    const { data, error } = await rpc(who, "purchase_request_open", { p_title: `${MARKER} Queue me`, p_items: [item] })
    if (error) throw new Error(`purchase_request_open: ${error.message}`)
    created.push(data)
    return data
}
const setApprovers = async (...people) => {
    await svc().from("ipas_signer_lists").delete().eq("list_key", "request_approvers")
    if (people.length) {
        const { error } = await svc().from("ipas_signer_lists").insert(people.map((p) => ({ list_key: "request_approvers", employee_id: p })))
        if (error) throw error
    }
}
const bells = async (id, recipient) =>
    (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", "PURCHASE_REQUEST_APPROVAL_NEEDED").eq("recipient_id", recipient)).data
// The list is the approval engine's (#1529); the old queue function is gone.
const queue = async (who) => {
    const { data, error } = await rpc(who, "approval_waiting_for_me", { p_type: "request_approval" })
    if (error) throw new Error(error.message)
    return data.map((r) => r.record_id)
}

beforeAll(async () => {
    await ensureCastLoaded()
})
beforeAll(() => setApprovers(ids.ipasSigner))
afterEach(() => setApprovers(ids.ipasSigner))
afterAll(async () => {
    await setApprovers()
    await svc().from("purchase_requests").delete().in("id", created)
})

describe("Request approval queue", () => {
    it("tells every approver when a non-approver opens a Direct request", async () => {
        await setApprovers(ids.ipasSigner, ids.hr)
        const id = await open("ordinary")
        expect(await bells(id, ids.ipasSigner)).toHaveLength(1)
        expect(await bells(id, ids.hr)).toHaveLength(1)
        expect(await bells(id, ids.ordinary)).toHaveLength(0)
    })

    it("does not ask an approver who opens the request themselves", async () => {
        await setApprovers(ids.ipasSigner, ids.ordinary)
        const id = await open("ordinary")
        expect(await bells(id, ids.ordinary)).toHaveLength(0)
    })

    it("tells every approver when a request opens with no signed-in person (a Stage Action)", async () => {
        await setApprovers(ids.ipasSigner, ids.ordinary)
        const { data, error } = await svc().from("purchase_requests").insert({ title: `${MARKER} Stage action`, created_by: null }).select("id").single()
        if (error) throw error
        created.push(data.id)
        expect(await bells(data.id, ids.ipasSigner)).toHaveLength(1)
        expect(await bells(data.id, ids.ordinary)).toHaveLength(1)
    })

    it("lists waiting requests for an approver and takes one off once answered", async () => {
        const id = await open()
        expect(await queue("ipasSigner")).toContain(id)
        const { error } = await rpc("ipasSigner", "approval_answer", { p_type: "request_approval", p_record: id, p_step: "approve", p_answer: "approved" })
        expect(error).toBeNull()
        expect(await queue("ipasSigner")).not.toContain(id)
    })

    it("lists nothing for someone not on the list", async () => {
        const id = await open()
        expect(await queue("outsider")).not.toContain(id)
        expect(await queue("ordinary")).not.toContain(id)
    })

    it("leaves out a soft-deleted request", async () => {
        const id = await open()
        await svc().from("purchase_requests").update({ deleted_at: new Date().toISOString() }).eq("id", id)
        expect(await queue("ipasSigner")).not.toContain(id)
    })
})
