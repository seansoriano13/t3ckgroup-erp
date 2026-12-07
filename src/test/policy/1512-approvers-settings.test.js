/**
 * Settings > Approvers (#1512, spec #1508): who may change the steps and lists, locked steps, steps that
 * apply to new Approvals only, and the two-person step. `superAdmin` edits; `ipasSigner` is the Request
 * approver; `ordinary` opens requests; `outsider` is on no list.
 * 20270101120000_1512_approvers_settings.sql
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { purgeEngine, setMode } from "./support/approvalContract.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const item = { name: `${MARKER} Cable`, quantity: 1, unit: "pcs", description: "" }
const created = []
const TYPE = "request_approval"

const open = async () => {
    const { data, error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Approvers`, p_items: [item] })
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
const step = async () => (await svc().from("approval_steps").select("*").eq("type_key", TYPE).eq("key", "approve").single()).data
const answer = (who, id, a, reason = null) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: "approve", p_answer: a, p_reason: reason })
const state = async (id) => (await svc().from("purchase_requests").select("approval_state").eq("id", id).single()).data.approval_state

beforeAll(async () => {
    await ensureCastLoaded()
    await setApprovers(ids.ipasSigner)
    await setMode(TYPE, "live")
})
afterAll(async () => {
    await svc().from("approval_steps").delete().eq("type_key", TYPE).neq("key", "approve")
    await svc().from("approval_steps").update({ locked: true, enabled: true, people_needed: 1 }).eq("type_key", TYPE).eq("key", "approve")
    await svc().from("approval_types").update({ blocks_editable: false, no_blocks: false }).eq("key", TYPE)
    await setMode(TYPE, "off")
    await setApprovers()
    await svc().from("ipas_signer_list_log").delete().in("list_key", ["markup"])
    await svc().from("costing_signer_lists").delete().eq("list_key", "markup")
    await svc().from("purchase_requests").delete().in("id", created)
    await purgeEngine(TYPE)
})

describe("who may change the steps", () => {
    it("refuses anyone who is not a Super Admin, for steps and for block or warn", async () => {
        for (const who of ["ordinary", "ipasSigner", "outsider"]) {
            const a = await rpc(who, "approval_set_step", { p_type: TYPE, p_step: "approve", p_enabled: true, p_people_needed: 1 })
            expect(a.error?.code).toBe("42501")
            const b = await rpc(who, "approval_set_blocks", { p_type: TYPE, p_no_blocks: true })
            expect(b.error?.code).toBe("42501")
        }
    })

    it("has no direct write on the steps for a signed-in person", async () => {
        const c = await clientFor("superAdmin")
        const { data } = await c.from("approval_steps").update({ people_needed: 2 }).eq("type_key", TYPE).select()
        expect(data ?? []).toHaveLength(0)
        expect((await step()).people_needed).toBe(1)
    })
})

describe("a locked step", () => {
    it("cannot be turned off or changed, through the function or through the table", async () => {
        const { error } = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: "approve", p_enabled: false, p_people_needed: 1 })
        expect(error?.code).toBe("42501")
        expect(error.message).toMatch(/locked/)
        const direct = await svc().from("approval_steps").update({ enabled: false }).eq("type_key", TYPE).eq("key", "approve")
        expect(direct.error?.code).toBe("42501")
        expect((await step()).enabled).toBe(true)
    })
})

describe("block or warn", () => {
    it("is refused where the type has its own rule (Request approval must never block)", async () => {
        const { error } = await rpc("superAdmin", "approval_set_blocks", { p_type: TYPE, p_no_blocks: true })
        expect(error?.code).toBe("42501")
    })
    it("is changed by a Super Admin where the type allows it", async () => {
        await svc().from("approval_types").update({ blocks_editable: true }).eq("key", TYPE)
        const { error } = await rpc("superAdmin", "approval_set_blocks", { p_type: TYPE, p_no_blocks: true })
        expect(error).toBeNull()
        expect((await svc().from("approval_types").select("no_blocks").eq("key", TYPE).single()).data.no_blocks).toBe(true)
        await svc().from("approval_types").update({ blocks_editable: false, no_blocks: false }).eq("key", TYPE)
    })
})

describe("turning a step off", () => {
    afterEach(async () => {
        await svc().from("approval_steps").delete().eq("type_key", TYPE).eq("key", "second")
    })
    it("leaves a waiting Approval alone and changes the next one; the last step stays on", async () => {
        await svc().from("approval_steps").update({ locked: false }).eq("type_key", TYPE).eq("key", "approve")
        const { error: addErr } = await svc().from("approval_steps").insert({
            type_key: TYPE, key: "second", position: 2, word: "Second look", who_kind: "list", who_ref: "request_approvers",
            answers: ["approved", "declined"], people_needed: 1, enabled: true, locked: false,
        })
        expect(addErr).toBeNull()

        const waiting = await open()
        const before = (await rpc("ipasSigner", "approval_for_record", { p_type: TYPE, p_record: waiting })).data
        expect(before.steps).toHaveLength(2)

        const off = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: "second", p_enabled: false, p_people_needed: 1 })
        expect(off.error).toBeNull()

        const after = (await rpc("ipasSigner", "approval_for_record", { p_type: TYPE, p_record: waiting })).data
        expect(after.steps).toHaveLength(2)
        const next = await open()
        const fresh = (await rpc("ipasSigner", "approval_for_record", { p_type: TYPE, p_record: next })).data
        expect(fresh.steps).toHaveLength(1)

        const last = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: "approve", p_enabled: false, p_people_needed: 1 })
        expect(last.error?.code).toBe("22023")
        expect(last.error.message).toMatch(/at least one step/)
        await svc().from("approval_steps").update({ locked: true }).eq("type_key", TYPE).eq("key", "approve")
    })
})

describe("a step that needs two people", () => {
    afterEach(async () => {
        await svc().from("approval_steps").update({ people_needed: 1, locked: true }).eq("type_key", TYPE).eq("key", "approve")
        await setApprovers(ids.ipasSigner)
    })

    it("needs two different people, and the first answer shows as one of two", async () => {
        await svc().from("approval_steps").update({ locked: false }).eq("type_key", TYPE).eq("key", "approve")
        const set = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: "approve", p_enabled: true, p_people_needed: 2 })
        expect(set.error).toBeNull()
        await setApprovers(ids.ipasSigner, ids.superAdmin)

        const id = await open()
        const first = await answer("ipasSigner", id, "approved")
        expect(first.error).toBeNull()
        expect(first.data.state).toBe("waiting")
        expect(first.data.progress).toEqual({ have: 1, needed: 2 })
        expect(await state(id)).toBe("waiting")

        const again = await answer("ipasSigner", id, "approved")
        expect(again.error?.code).toBe("42501")
        expect(again.error.message).toMatch(/already answered/)
        const queue = (await rpc("ipasSigner", "approval_waiting_for_me", { p_type: TYPE })).data ?? []
        expect(queue.some((r) => r.record_id === id)).toBe(false)
        const other = (await rpc("superAdmin", "approval_waiting_for_me", { p_type: TYPE })).data ?? []
        expect(other.some((r) => r.record_id === id)).toBe(true)

        const second = await answer("superAdmin", id, "approved")
        expect(second.error).toBeNull()
        expect(second.data.state).toBe("approved")
        expect(await state(id)).toBe("approved")
    })

    it("closes at once on a no from either person", async () => {
        await svc().from("approval_steps").update({ locked: false }).eq("type_key", TYPE).eq("key", "approve")
        await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: "approve", p_enabled: true, p_people_needed: 2 })
        const id = await open()
        expect((await answer("ipasSigner", id, "approved")).error).toBeNull()
        const no = await answer("ipasSigner", id, "declined", "not this one")
        expect(no.error).toBeNull()
        expect(await state(id)).toBe("declined")
    })
})

describe("adding someone to the Request approver list", () => {
    it("lets them answer a request that is already waiting", async () => {
        await setApprovers(ids.ipasSigner)
        const id = await open()
        const before = await answer("superAdmin", id, "approved")
        expect(before.error?.code).toBe("42501")
        await svc().from("ipas_signer_lists").insert({ list_key: "request_approvers", employee_id: ids.superAdmin })
        const after = await answer("superAdmin", id, "approved")
        expect(after.error).toBeNull()
        expect(await state(id)).toBe("approved")
        await setApprovers(ids.ipasSigner)
    })
})

describe("the Costing Matrix lists", () => {
    it("log who changed them beside the IPAS lists, and only a Super Admin changes one", async () => {
        const c = await clientFor("superAdmin")
        const add = await c.from("costing_signer_lists").insert({ list_key: "markup", employee_id: ids.outsider })
        expect(add.error).toBeNull()
        const { data: log } = await svc().from("ipas_signer_list_log").select("*").eq("list_key", "markup").eq("employee_id", ids.outsider)
        expect(log).toHaveLength(1)
        expect(log[0].action).toBe("added")
        expect(log[0].actor_id).toBe(ids.superAdmin)

        const denied = await (await clientFor("ordinary")).from("costing_signer_lists").insert({ list_key: "markup", employee_id: ids.ordinary })
        expect(denied.error).not.toBeNull()
        const rm = await c.from("costing_signer_lists").delete().eq("list_key", "markup").eq("employee_id", ids.outsider)
        expect(rm.error).toBeNull()
        const { data: log2 } = await svc().from("ipas_signer_list_log").select("action").eq("list_key", "markup").order("created_at")
        expect(log2.map((r) => r.action)).toEqual(["added", "removed"])
    })
})
