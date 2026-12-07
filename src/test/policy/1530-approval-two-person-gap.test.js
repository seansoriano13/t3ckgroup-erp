/**
 * Two-person step, closed by a no (spec #1508): nobody adds a yes afterwards, and a changed
 * answer never counts one person twice. 20270101130000_approval_two_person_gap.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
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
    const { data, error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Gap`, p_items: [item] })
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
const answer = (who, id, a, reason = null) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: "approve", p_answer: a, p_reason: reason })
const state = async (id) => (await svc().from("purchase_requests").select("approval_state").eq("id", id).single()).data.approval_state

beforeAll(async () => {
    await ensureCastLoaded()
    await setApprovers(ids.ipasSigner, ids.superAdmin)
    await setMode(TYPE, "live")
    await svc().from("approval_steps").update({ locked: false }).eq("type_key", TYPE).eq("key", "approve")
    const set = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: "approve", p_enabled: true, p_people_needed: 2 })
    if (set.error) throw new Error(set.error.message)
})
afterAll(async () => {
    await svc().from("approval_steps").update({ locked: true, enabled: true, people_needed: 1 }).eq("type_key", TYPE).eq("key", "approve")
    await setMode(TYPE, "off")
    await setApprovers()
    await svc().from("purchase_requests").delete().in("id", created)
    await purgeEngine(TYPE)
})

describe("a two-person step whose answer can change", () => {
    it("takes no yes after a no closed it", async () => {
        const id = await open()
        expect((await answer("ipasSigner", id, "approved")).error).toBeNull()
        expect((await answer("superAdmin", id, "declined", "no")).error).toBeNull()
        expect(await state(id)).toBe("declined")

        const again = await answer("ipasSigner", id, "approved")
        expect(again.error?.code).toBe("AP409")
        const other = await answer("superAdmin", id, "approved")
        expect(other.error?.code).toBe("AP409")
        expect(await state(id)).toBe("declined")
    })

    it("counts a person once, and keeps the cleared answer", async () => {
        const id = await open()
        expect((await answer("ipasSigner", id, "approved")).error).toBeNull()
        expect((await answer("superAdmin", id, "declined", "no")).error).toBeNull()
        const take = await rpc("superAdmin", "approval_take_back", { p_type: TYPE, p_record: id, p_step: "approve", p_reason: "mistake" })
        expect(take.error).toBeNull()
        expect(await state(id)).toBe("waiting")
        // A take-back starts the step again: the old yes is cleared, so one person gives it afresh and counts once.
        expect((await answer("ipasSigner", id, "approved")).error).toBeNull()
        const dup = await answer("ipasSigner", id, "approved")
        expect(dup.error?.code).toBe("42501")
        expect(await state(id)).toBe("waiting")
        expect((await answer("superAdmin", id, "approved")).error).toBeNull()
        expect(await state(id)).toBe("approved")
        const { data: rows } = await svc().from("approval_answers").select("answered_by,answer,cleared_at,cleared_reason").eq("approval_id",
            (await svc().from("approvals").select("id").eq("record_id", id).single()).data.id)
        expect(rows.filter((r) => r.cleared_at === null && r.answer === "approved")).toHaveLength(2)
        expect(rows.some((r) => r.cleared_at !== null)).toBe(true)
    })
})
