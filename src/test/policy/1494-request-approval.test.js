/**
 * Request approval (#1494, spec #1493): the database rules.
 *
 * `ipasSigner` is the Request approver; `ordinary` opens requests; `outsider` has no Purchasing access.
 * 20261231080000_1494_request_approval.sql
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
    const { data, error } = await rpc(who, "purchase_request_open", { p_title: `${MARKER} Approve me`, p_items: [item] })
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
// Every answer goes through the approval engine (#1529); the old answer function is gone.
const answer = (who, id, a, reason = null) =>
    rpc(who, "approval_answer", { p_type: "request_approval", p_record: id, p_step: "approve", p_answer: a, p_reason: reason })
const bells = async (id, type, recipient) =>
    (await svc().from("notifications").select("id").eq("reference_id", id).eq("type", type).eq("recipient_id", recipient)).data

beforeAll(async () => {
    await ensureCastLoaded()
})
beforeAll(() => setApprovers(ids.ipasSigner))
afterEach(() => setApprovers(ids.ipasSigner))
afterAll(async () => {
    await setApprovers()
    await svc().from("purchase_requests").delete().in("id", created)
})

describe("Request approval", () => {
    it("starts a new request as waiting, and rings the approver", async () => {
        const id = await open()
        const r = await row(id)
        expect(r.approval_state).toBe("waiting")
        expect(r.approval_by).toBeNull()
        expect(await bells(id, "PURCHASE_REQUEST_APPROVAL_NEEDED", ids.ipasSigner)).toHaveLength(1)
    })

    it("starts a request opened by an approver as approved, with no bell for them", async () => {
        const id = await open("ipasSigner")
        const r = await row(id)
        expect(r.approval_state).toBe("approved")
        expect(r.approval_by).toBe(ids.ipasSigner)
        expect(r.approval_at).not.toBeNull()
        expect(await bells(id, "PURCHASE_REQUEST_APPROVAL_NEEDED", ids.ipasSigner)).toHaveLength(0)
    })

    it("leaves an old request null, and refuses to answer it", async () => {
        const id = await open()
        await svc().from("purchase_requests").update({ approval_state: null }).eq("id", id)
        const { error } = await answer("ipasSigner", id, "approved")
        expect(error).not.toBeNull()
    })

    it("lets only an approver answer", async () => {
        const id = await open()
        expect((await answer("outsider", id, "approved")).error?.code).toBe("42501")
        expect((await answer("ordinary", id, "approved")).error?.code).toBe("42501")
        expect((await row(id)).approval_state).toBe("waiting")
    })

    it("needs a reason to decline, and stores it", async () => {
        const id = await open()
        expect((await answer("ipasSigner", id, "declined", "  ")).error).not.toBeNull()
        expect((await answer("ipasSigner", id, "declined", "Too dear")).error).toBeNull()
        const r = await row(id)
        expect(r.approval_state).toBe("declined")
        expect(r.approval_reason).toBe("Too dear")
        expect(await bells(id, "PURCHASE_REQUEST_APPROVAL_ANSWERED", ids.ordinary)).toHaveLength(1)
        expect(await bells(id, "PURCHASE_REQUEST_APPROVAL_ANSWERED", ids.ipasSigner)).toHaveLength(0)
    })

    it("can change the answer, clearing the reason, and writes a chat event each time", async () => {
        const id = await open()
        await answer("ipasSigner", id, "declined", "Not now")
        expect((await answer("ipasSigner", id, "approved")).error).toBeNull()
        const r = await row(id)
        expect(r.approval_state).toBe("approved")
        expect(r.approval_reason).toBeNull()
        const events = (await svc().from("purchase_request_messages").select("content, metadata").eq("request_id", id)).data
            .filter((m) => m.metadata?.event === "approval_answered")
        expect(events).toHaveLength(2)
        expect(events.map((e) => e.content).join("|")).toMatch(/Declined by .*: Not now/)
    })

    it("refuses a deleted request", async () => {
        const id = await open()
        await svc().from("purchase_requests").update({ deleted_at: new Date().toISOString() }).eq("id", id)
        expect((await answer("ipasSigner", id, "approved")).error).not.toBeNull()
    })

    it("lets an approver without Purchasing access read the request, its items and chat, but no IPAS", async () => {
        const id = await open()
        await setApprovers(ids.outsider)
        const c = await clientFor("outsider")
        expect((await c.from("purchase_requests").select("id").eq("id", id)).data).toHaveLength(1)
        expect((await c.from("purchase_request_items").select("id").eq("request_id", id)).data.length).toBeGreaterThan(0)
        expect((await c.from("purchase_request_messages").select("id").eq("request_id", id)).data.length).toBeGreaterThan(0)
        const { data: canIpas } = await c.rpc("ipas_can_read")
        expect(canIpas).toBe(false)
    })

    it("hides the request from someone off the list", async () => {
        const id = await open()
        const c = await clientFor("outsider")
        expect((await c.from("purchase_requests").select("id").eq("id", id)).data).toHaveLength(0)
    })

    it("accepts the list key for a Super Admin to set", async () => {
        const { error } = await rpc("superAdmin", "ipas_set_signer_list", { p_list_key: "request_approvers", p_employee_ids: [ids.ipasSigner] })
        expect(error).toBeNull()
    })
})
