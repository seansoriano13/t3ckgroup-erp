/**
 * The Transmittal Chat (#1565, spec #1564). `transmittal_messages` is append-only:
 *   - Whoever can open the slip (transmittal_can_read) reads and posts; a non-reader is refused both.
 *   - There is no update or delete policy, so neither changes a row.
 *   - A post works on a Closed and on a Cancelled slip, and on a Draft.
 *   - A message cannot pose as another person, and cannot carry an event line.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded, castEmail } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

const HEADER = { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" }

async function raiseSlip() {
    const { data, error } = await rpc("warehouse", "transmittal_create", {
        p_fields: HEADER,
        p_product_ids: [],
        p_reference_ids: [],
        p_lines: [{ kind: "typed", description: "Sample", unit: "Unit", quantity: 1 }],
    })
    if (error) throw new Error(`transmittal_create: ${error.message}`)
    return data
}

/** Forces a state the way no screen can: the superuser connection with the triggers off. */
async function forceState(id, state) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        if (state === "closed") {
            // A Closed slip carries two different Check by signatories (transmittals_check_by_chk).
            await client.query(
                `update public.transmittals set state = $2, closed_at = now(), submitted_at = coalesce(submitted_at, now()),
                    check_by_first_id = $3, check_by_first_at = now(),
                    check_by_second_id = $4, check_by_second_at = now()
                 where id = $1`,
                [id, state, ids.warehouse, ids.technical],
            )
        } else {
            await client.query("update public.transmittals set state = $2 where id = $1", [id, state])
        }
        await client.query("commit")
    } finally {
        client.release()
    }
}

const post = async (who, slipId, content = "Line 3 is missing", over = {}) => {
    const c = await clientFor(who)
    return c.from("transmittal_messages").insert({ transmittal_id: slipId, author_id: ids[who], content, metadata: {}, ...over }).select().single()
}

let slip

beforeAll(async () => {
    await ensureCastLoaded()
    const { error } = await svc()
        .from("ipas_signer_lists")
        .upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (error) throw new Error(`Seeding the warehouse list for ${castEmail("warehouse")}: ${error.message}`)
    const tech = await svc()
        .from("ipas_signer_lists")
        .upsert({ list_key: "transmittal_technical", employee_id: ids.technical }, { onConflict: "list_key,employee_id" })
    if (tech.error) throw tech.error
    slip = await raiseSlip()
})

afterAll(async () => {
    await svc().from("transmittal_messages").delete().eq("transmittal_id", slip.id)
    await svc().from("ipas_signer_lists").delete().eq("employee_id", ids.warehouse).eq("list_key", "transmittal_warehouse")
    await svc().from("ipas_signer_lists").delete().eq("employee_id", ids.technical).eq("list_key", "transmittal_technical")
})

describe("who reads and posts on a Transmittal's chat", () => {
    it("lets a reader post and read it back, and refuses a non-reader both", async () => {
        const ok = await post("warehouse", slip.id)
        expect(ok.error).toBeNull()

        const tech = await (await clientFor("technical")).from("transmittal_messages").select("id").eq("transmittal_id", slip.id)
        expect(tech.error).toBeNull()
        expect(tech.data.map((m) => m.id)).toContain(ok.data.id)

        const readBy = await (await clientFor("ordinary")).from("transmittal_messages").select("id").eq("transmittal_id", slip.id)
        expect(readBy.data ?? []).toHaveLength(0)
        const refused = await post("ordinary", slip.id, "Let me in")
        expect(refused.error).not.toBeNull()
    })

    it("refuses a message written in someone else's name, and an event line", async () => {
        const other = await post("warehouse", slip.id, "Not me", { author_id: ids.technical })
        expect(other.error).not.toBeNull()
        const event = await post("warehouse", slip.id, "Signed", { metadata: { event: "signed" } })
        expect(event.error).not.toBeNull()
    })
})

describe("the chat is append-only", () => {
    it("changes nothing on update or delete", async () => {
        const { data: msg } = await post("warehouse", slip.id, "Keep me")
        const c = await clientFor("warehouse")
        await c.from("transmittal_messages").update({ content: "Edited" }).eq("id", msg.id)
        await c.from("transmittal_messages").delete().eq("id", msg.id)
        const { data } = await svc().from("transmittal_messages").select("content").eq("id", msg.id).single()
        expect(data.content).toBe("Keep me")
    })
})

describe("the chat stays open whatever the slip's state", () => {
    it("takes a post on a Closed slip", async () => {
        const closed = await raiseSlip()
        await forceState(closed.id, "closed")
        expect((await post("warehouse", closed.id, "Late problem")).error).toBeNull()
    })

    it("takes a post on a Cancelled slip", async () => {
        const gone = await raiseSlip()
        const cancelled = await rpc("warehouse", "transmittal_cancel", { p_transmittal_id: gone.id, p_reason: "Raised twice" })
        expect(cancelled.error).toBeNull()
        expect((await post("warehouse", gone.id, "Why was it cancelled?")).error).toBeNull()
    })
})

describe("who hears a post (#1566)", () => {
    const heard = async (slipId, who, type) => {
        const { data, error } = await svc().from("notifications").select("id,type").eq("reference_id", slipId).eq("recipient_id", ids[who]).eq("type", type)
        if (error) throw error
        return data
    }

    it("tells the preparer about a message, and never the author", async () => {
        const s = await raiseSlip()
        expect((await post("technical", s.id, "Box 2 is open")).error).toBeNull()
        expect(await heard(s.id, "warehouse", "TRANSMITTAL_MESSAGE")).toHaveLength(1)
        expect(await heard(s.id, "technical", "TRANSMITTAL_MESSAGE")).toHaveLength(0)
        expect(await heard(s.id, "technical", "TRANSMITTAL_MENTION")).toHaveLength(0)
    })

    it("tells a mentioned reader once, with no extra message notice, and tells an earlier poster of a plain message", async () => {
        const s = await raiseSlip()
        await post("technical", s.id, "First")
        const mention = { mentions: [{ id: ids.technical, name: "Technical" }] }
        expect((await post("warehouse", s.id, "Please look", { metadata: mention })).error).toBeNull()
        expect(await heard(s.id, "technical", "TRANSMITTAL_MENTION")).toHaveLength(1)
        expect(await heard(s.id, "technical", "TRANSMITTAL_MESSAGE")).toHaveLength(0)
        expect(await heard(s.id, "warehouse", "TRANSMITTAL_MENTION")).toHaveLength(0)

        await post("warehouse", s.id, "Plain follow-up")
        expect(await heard(s.id, "technical", "TRANSMITTAL_MESSAGE")).toHaveLength(1)
    })

    it("does not tell a mentioned person who cannot open the slip", async () => {
        const s = await raiseSlip()
        await post("warehouse", s.id, "Hello", { metadata: { mentions: [{ id: ids.ordinary, name: "Ordinary" }] } })
        expect(await heard(s.id, "ordinary", "TRANSMITTAL_MENTION")).toHaveLength(0)
    })
})

describe("who can be mentioned (transmittal_chat_people)", () => {
    it("lists readers (a Transmittal list member) and leaves out a non-reader; a non-reader gets nothing", async () => {
        const { data, error } = await rpc("warehouse", "transmittal_chat_people", {})
        expect(error).toBeNull()
        const got = data.map((p) => p.id)
        expect(got).toContain(ids.technical)
        expect(got).not.toContain(ids.ordinary)
        const refused = await rpc("ordinary", "transmittal_chat_people", {})
        expect(refused.data ?? []).toHaveLength(0)
    })
})
