/**
 * A submitted or closed Transmittal stays editable (hotfix): the preparer or
 * Purchasing changes it, lines keep their ids and ratings, the Checking ticks
 * stay, and what changed is posted on the slip's Chat.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeFixtureTransmittals } from "./support/transmittals.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

const HEADER = { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" }
const line = (over = {}) => ({ kind: "typed", description: "Sample", unit: "Unit", quantity: 1, ...over })

async function raiseSubmitted() {
    const made = await rpc("warehouse", "transmittal_create", { p_fields: HEADER, p_product_ids: [], p_reference_ids: [], p_lines: [line()] })
    if (made.error) throw made.error
    const sent = await rpc("warehouse", "transmittal_submit", { p_transmittal_id: made.data.id })
    if (sent.error) throw sent.error
    return made.data.id
}

const edit = (who, id, lines, fields = {}) =>
    rpc(who, "transmittal_update_draft", {
        p_transmittal_id: id,
        p_fields: { ...HEADER, ...fields },
        p_product_ids: [],
        p_reference_ids: [],
        p_lines: lines,
    })

const linesOf = async (id) => (await svc().from("transmittal_lines").select("*").eq("transmittal_id", id).order("position")).data
const chatOf = async (id) => (await svc().from("transmittal_messages").select("*").eq("transmittal_id", id)).data

beforeAll(async () => {
    await ensureCastLoaded()
    const { error } = await svc()
        .from("ipas_signer_lists")
        .upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (error) throw error
})

afterAll(async () => {
    await purgeFixtureTransmittals("%@%")
})

describe("editing a submitted Transmittal", () => {
    it("changes the slip, keeps the line id and the Checking ticks, and writes the change in chat", async () => {
        const id = await raiseSubmitted()
        const [before] = await linesOf(id)

        const done = await edit("warehouse", id, [line({ id: before.id, quantity: 3 }), line({ description: "Extra" })], {
            priority: "low",
            check_technical: true,
        })
        expect(done.error).toBeNull()

        const after = await linesOf(id)
        expect(after.map((l) => [l.description, Number(l.quantity)])).toEqual([["Sample", 3], ["Extra", 1]])
        expect(after[0].id).toBe(before.id)

        const slip = (await svc().from("transmittals").select("*").eq("id", id).single()).data
        expect(slip).toMatchObject({ state: "warehouse_checking", priority: "low", check_technical: false })

        const [message] = await chatOf(id)
        expect(message.author_id).toBe(ids.warehouse)
        expect(message.content).toContain("Priority: High → Low")
        expect(message.content).toContain("Line 1 (Sample), quantity: 1 → 3")
        expect(message.content).toContain("Added line: Extra (1 Unit)")
    })

    it("writes nothing when nothing changed, and still refuses a direct change", async () => {
        const id = await raiseSubmitted()
        const [before] = await linesOf(id)

        expect((await edit("warehouse", id, [line({ id: before.id })])).error).toBeNull()
        expect(await chatOf(id)).toHaveLength(0)

        const direct = await svc().from("transmittal_lines").update({ quantity: 99 }).eq("id", before.id)
        expect(direct.error?.message ?? "").toMatch(/submitted/)
    })

    it("refuses someone who is neither the preparer nor Purchasing, and a cancelled slip", async () => {
        const id = await raiseSubmitted()
        expect((await edit("ordinary", id, [line()])).error).not.toBeNull()

        await rpc("warehouse", "transmittal_cancel", { p_transmittal_id: id, p_reason: "Raised twice" })
        expect((await edit("warehouse", id, [line()])).error?.message ?? "").toMatch(/cancelled/)
    })
})
