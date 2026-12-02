/**
 * Four small database rules are closed: condition ticks, chat reactions, the FAQ
 * and the old revenue notes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, rlsStatus } from "./support/stack.js"
import { tryInsert } from "./support/access.js"
import { MARKER, makeSor, makeTask } from "./support/rows.js"

const svc = () => serviceClient()
let saleTypeId, flowId, stageId, conditionId, sorId, taskId, activityId, originalFaq, noteId
const REACT = "+1"

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Lockdowns` }).select("id").single()).data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    stageId = (await svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} A`, sort_order: 10 }).select("id").single()).data.id
    conditionId = (
        await svc().from("stage_conditions").insert({ stage_id: stageId, kind: "tickbox", label: `${MARKER} ok`, is_required: false }).select("id").single()
    ).data.id
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })

    taskId = await makeTask({ loggedBy: ids.ordinary })
    const act = await svc()
        .from("task_activity")
        .insert({ task_id: taskId, author_id: ids.ordinary, type: "COMMENT", content: "Lockdown check" })
        .select("id")
        .single()
    if (act.error) throw new Error(act.error.message)
    activityId = act.data.id

    originalFaq = (await svc().from("faq_data").select("*").eq("id", 1).maybeSingle()).data

    const note = await svc().from("revenue_activity_logs").insert({ content: `${MARKER} note` }).select("id").single()
    if (note.error) throw new Error(note.error.message)
    noteId = note.data.id
})

afterAll(async () => {
    if (noteId) await svc().from("revenue_activity_logs").delete().eq("id", noteId)
    await svc().from("sor_condition_status").delete().eq("opportunity_id", sorId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    await svc().from("stage_conditions").delete().eq("id", conditionId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
    await svc().from("task_activity").delete().eq("task_id", taskId)
    await svc().from("tasks").delete().eq("id", taskId)
    if (originalFaq) await svc().from("faq_data").upsert(originalFaq)
    else await svc().from("faq_data").delete().eq("id", 1)
})

const react = (client, who) =>
    client.rpc("toggle_chat_reaction", { p_table: "task_activity", p_message_id: activityId, p_user_id: who, p_emoji: REACT })

describe("condition ticks", () => {
    it("have row level security on", async () => {
        expect((await rlsStatus("sor_condition_status")).enabled).toBe(true)
    })

    it("cannot be added by a member who cannot see the SOR", async () => {
        const ordinary = await clientFor("ordinary")
        const res = await tryInsert(ordinary, "sor_condition_status", {
            opportunity_id: sorId,
            condition_id: conditionId,
            satisfied_by: ids.ordinary,
        })
        expect(res.ok).toBe(false)
    })
})

describe("chat reactions", () => {
    it("refuse a caller who is not signed in", async () => {
        const { error } = await react(anonymousClient(), ids.ordinary)
        expect(error).toBeTruthy()
    })

    it("refuse someone who cannot see the message, and leave it unchanged", async () => {
        const outsider = await clientFor("outsider")
        const { error } = await react(outsider, ids.outsider)
        expect(error?.code).toBe("42501")
        const row = (await svc().from("task_activity").select("metadata").eq("id", activityId).single()).data
        expect(row.metadata?.reactions?.[REACT] ?? []).toEqual([])
    })

    it("let the author react as themselves, but not as someone else", async () => {
        const ordinary = await clientFor("ordinary")
        const own = await react(ordinary, ids.ordinary)
        expect(own.error).toBeNull()
        expect(own.data.reactions[REACT]).toContain(ids.ordinary)

        const other = await react(ordinary, ids.outsider)
        expect(other.error?.code).toBe("42501")
    })
})

describe("FAQ", () => {
    it("is not rewritable by an ordinary member, but is by HR", async () => {
        const ordinary = await clientFor("ordinary")
        const refused = await ordinary
            .from("faq_data")
            .upsert({ id: 1, categories: [{ id: "x", label: `${MARKER} nope`, items: [] }] })
            .select("id")
        expect(refused.error || (refused.data ?? []).length === 0).toBeTruthy()

        const hr = await clientFor("hr")
        const allowed = await hr
            .from("faq_data")
            .upsert({ id: 1, categories: originalFaq?.categories ?? [] })
            .select("id")
        expect(allowed.error).toBeNull()
        expect(allowed.data.length).toBe(1)
    })
})

describe("old revenue notes", () => {
    it("cannot be read without signing in, nor added by an ordinary member", async () => {
        const { data } = await anonymousClient().from("revenue_activity_logs").select("id")
        expect(data ?? []).toEqual([])

        const ordinary = await clientFor("ordinary")
        const res = await tryInsert(ordinary, "revenue_activity_logs", { author_id: ids.ordinary, content: `${MARKER} note` })
        expect(res.ok).toBe(false)
    })
})
