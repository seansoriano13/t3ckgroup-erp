/**
 * Team chat for an Employee Group (#1957, spec #1956). The group is the only right:
 *   - A member reads and posts; anyone else, a Super Admin outside the group included, does neither.
 *   - Joining opens the chat from that day; leaving closes it at once, files and live nudges included.
 *   - Only a Super Admin turns it on or off, with a history line; off keeps the messages, read-only.
 *   - A mention comes through a muted chat; a muted chat still counts unread.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import pg from "pg"
import { ids, clientFor, ensureCastLoaded, castEmail } from "./support/cast.js"
import { serviceClient, sql, ensureRealtimeShim, DB_URL } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

let groupId
const files = []

const say = (who, content, over = {}) => rpc(who, "post_team_chat_message", { p_group_id: groupId, p_content: content, ...over })
const read = async (who) => {
    const { data, error } = await (await clientFor(who)).from("team_chat_messages").select("content").eq("group_id", groupId).order("created_at")
    if (error) throw new Error(error.message)
    return data.map((m) => m.content)
}
const listed = async (who) => {
    const { data, error } = await rpc(who, "get_my_team_chats")
    if (error) throw new Error(error.message)
    return data.find((c) => c.entity_id === groupId)
}
const notices = async (who) => {
    const { data } = await svc().from("notifications").select("type, message").eq("recipient_id", ids[who]).eq("reference_id", groupId)
    return data
}
const turn = (who, on) => rpc(who, "set_team_chat", { p_group_id: groupId, p_on: on })
const join = (who) => svc().from("employee_group_members").insert({ group_id: groupId, employee_id: ids[who] })
const leave = (who) => svc().from("employee_group_members").delete().eq("group_id", groupId).eq("employee_id", ids[who])

/** Who the database sends a live nudge to when `who` posts, caught by a stand-in `realtime.send` and rolled back. */
async function nudged(who) {
    await ensureRealtimeShim()
    // The `realtime` schema belongs to supabase_admin.
    const client = new pg.Client({ connectionString: DB_URL.replace("//postgres:", "//supabase_admin:") })
    await client.connect()
    try {
        await client.query("begin")
        await client.query("create table realtime._sent (topic text, payload jsonb)")
        await client.query("grant all on realtime._sent to public")
        await client.query(`create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true)
            returns void language sql security definer as 'insert into realtime._sent values (topic, payload)'`)
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ email: castEmail(who), role: "authenticated" })])
        await client.query("select public.post_team_chat_message($1, 'live check')", [groupId])
        const { rows } = await client.query("select topic, payload from realtime._sent")
        return rows
    } finally {
        await client.query("rollback")
        await client.end()
    }
}

beforeAll(async () => {
    await ensureCastLoaded()
    const group = await svc().from("employee_groups").insert({ name: `${MARKER} Van team`, created_by: ids.superAdmin }).select("id").single()
    if (group.error) throw new Error(group.error.message)
    groupId = group.data.id
    // Ordinary is hand-picked; the LOGISTICS Team is the outsider.
    await join("ordinary")
    await svc().from("employee_group_teams").insert({ group_id: groupId, team: "LOGISTICS" })
})

afterAll(async () => {
    if (files.length) await svc().storage.from("team-chat-files").remove(files)
    await svc().from("notifications").delete().eq("reference_id", groupId)
    await svc().from("chat_read_receipts").delete().eq("entity_id", groupId)
    await svc().from("system_audit_logs").delete().eq("entity_id", groupId)
    await svc().from("employee_groups").delete().eq("id", groupId)
})

describe("on and off", () => {
    it("lets only a Super Admin turn it on, and writes a history line", async () => {
        expect((await say("ordinary", "too early")).error?.message).toMatch(/is off/)
        expect((await turn("ordinary", true)).error?.message).toMatch(/Super Admin/)
        expect((await turn("superAdmin", true)).error).toBeNull()
        const { data } = await svc().from("system_audit_logs").select("author_id, content, metadata").eq("entity_id", groupId)
        expect(data).toHaveLength(1)
        expect(data[0].author_id).toBe(ids.superAdmin)
        expect(data[0].metadata).toMatchObject({ from: "off", to: "on" })
    })

    it("takes no write that goes round the functions", async () => {
        const c = await clientFor("ordinary")
        const insert = await c.from("team_chat_messages").insert({ group_id: groupId, author_id: ids.ordinary, content: "direct" })
        expect(insert.error?.code).toBe("42501")
        const flip = await (await clientFor("superAdmin")).from("team_chats").update({ state: "off" }).eq("group_id", groupId)
        expect(flip.error?.code).toBe("42501")
    })
})

describe("who reads and writes", () => {
    it("lets hand-picked and Team members talk, and nobody else", async () => {
        expect((await say("ordinary", "Who has the van?")).error).toBeNull()
        expect((await say("outsider", "I do")).error).toBeNull()
        expect(await read("ordinary")).toEqual(["Who has the van?", "I do"])

        for (const who of ["dealOwner", "superAdmin"]) {
            expect(await read(who)).toEqual([])
            expect((await say(who, "let me in")).error?.message).toMatch(/Only members/)
            expect(await listed(who)).toBeUndefined()
            expect((await rpc(who, "team_chat_people", { p_group_id: groupId })).data).toEqual([])
            expect((await rpc(who, "set_team_chat_mute", { p_group_id: groupId, p_muted: true })).error).not.toBeNull()
        }
    })

    it("shows a newcomer the chat from the day they joined, not before", async () => {
        const old = await svc().from("team_chat_messages").insert({ group_id: groupId, author_id: ids.ordinary, content: "last week", created_at: new Date(Date.now() - 7 * 86400000).toISOString() })
        expect(old.error).toBeNull()
        await join("support")
        expect(await read("support")).toEqual(["Who has the van?", "I do"])
        // Ordinary joined today too in this run, so date their membership back.
        await sql().query("update public.team_chat_joins set joined_at = now() - interval '30 days' where group_id = $1 and employee_id = $2", [groupId, ids.ordinary])
        expect(await read("ordinary")).toContain("last week")
    })

    it("closes at once on leaving: reading, writing, the list and live nudges", async () => {
        const before = (await nudged("ordinary")).map((r) => r.topic)
        expect(before).toContain(`team-chat:${ids.support}`)
        await leave("support")
        expect(await read("support")).toEqual([])
        expect((await say("support", "still here?")).error?.message).toMatch(/Only members/)
        expect(await listed("support")).toBeUndefined()
        const after = await nudged("ordinary")
        const topics = after.map((r) => r.topic)
        expect(topics).toEqual(expect.arrayContaining([`team-chat:${ids.ordinary}`, `team-chat:${ids.outsider}`]))
        expect(topics).not.toContain(`team-chat:${ids.support}`)
        expect(topics).not.toContain(`team-chat:${ids.dealOwner}`)
        expect(Object.keys(after[0].payload).sort()).toEqual(["group_id", "id"])
    })

    it("closes for someone whose Team changes", async () => {
        await svc().from("employees").update({ sub_department: "NGO" }).eq("id", ids.outsider)
        try {
            expect(await read("outsider")).toEqual([])
        } finally {
            await svc().from("employees").update({ sub_department: "LOGISTICS" }).eq("id", ids.outsider)
        }
        expect((await read("outsider")).length).toBeGreaterThan(0)
    })

    it("lets a person listen only to their own live topic", async () => {
        const mine = await rpc("ordinary", "team_chat_topic_allowed", { p_topic: `team-chat:${ids.ordinary}` })
        const theirs = await rpc("ordinary", "team_chat_topic_allowed", { p_topic: `team-chat:${ids.outsider}` })
        const other = await rpc("ordinary", "team_chat_topic_allowed", { p_topic: "tasks-changes" })
        expect([mine.data, theirs.data, other.data]).toEqual([true, false, true])
    })

    it("keeps read marks of the chat to its members", async () => {
        const c = await clientFor("ordinary")
        const mark = await c.from("chat_read_receipts").upsert({ user_id: ids.ordinary, entity_type: "TEAM", entity_id: groupId }, { onConflict: "user_id,entity_type,entity_id" })
        expect(mark.error).toBeNull()
        const seen = async (who) => (await (await clientFor(who)).from("chat_read_receipts").select("user_id").eq("entity_type", "TEAM").eq("entity_id", groupId)).data
        expect(await seen("outsider")).toHaveLength(1)
        expect(await seen("dealOwner")).toEqual([])
    })
})

describe("files", () => {
    const body = () => new Blob(["x"], { type: "text/plain" })

    it("are uploaded and opened by members only, and only for messages they can see", async () => {
        const path = `${groupId}/${crypto.randomUUID()}/note.txt`
        const mine = await (await clientFor("ordinary")).storage.from("team-chat-files").upload(path, body())
        expect(mine.error).toBeNull()
        files.push(path)

        const stranger = await (await clientFor("dealOwner")).storage.from("team-chat-files").upload(`${groupId}/${crypto.randomUUID()}/x.txt`, body())
        expect(stranger.error).not.toBeNull()

        const open = async (who) => (await (await clientFor(who)).storage.from("team-chat-files").createSignedUrl(path, 60)).error
        // Uploaded but not yet in a message: only the uploader.
        expect(await open("outsider")).not.toBeNull()

        const attachment = [{ path, name: "note.txt", type: "text/plain", bytes: 1 }]
        expect((await say("outsider", "", { p_attachments: attachment })).error?.message).toMatch(/not uploaded/)
        expect((await say("ordinary", "", { p_attachments: attachment })).error).toBeNull()
        expect(await open("outsider")).toBeNull()
        expect(await open("dealOwner")).not.toBeNull()

        await leave("ordinary")
        try {
            expect(await open("ordinary")).not.toBeNull()
        } finally {
            await join("ordinary")
        }
    })
})

describe("mentions, mute and unread", () => {
    it("resolves everyone at send time, and tells a muted member only about a mention", async () => {
        await svc().from("notifications").delete().eq("reference_id", groupId)
        expect((await rpc("outsider", "set_team_chat_mute", { p_group_id: groupId, p_muted: true })).error).toBeNull()
        await rpc("outsider", "get_my_team_chats")
        await (await clientFor("outsider")).from("chat_read_receipts").upsert({ user_id: ids.outsider, entity_type: "TEAM", entity_id: groupId }, { onConflict: "user_id,entity_type,entity_id" })

        await say("ordinary", "quiet one")
        expect(await notices("outsider")).toEqual([])
        const muted = await listed("outsider")
        expect(muted).toMatchObject({ is_muted: true, is_unread: true, unread_count: 1 })

        const all = await say("ordinary", "@everyone lunch", { p_mention_everyone: true })
        expect(all.data.metadata.everyone).toBe(true)
        expect(all.data.metadata.mentions.map((m) => m.id)).toContain(ids.outsider)
        expect(all.data.metadata.mentions.map((m) => m.id)).not.toContain(ids.dealOwner)
        expect((await notices("outsider")).map((n) => n.type)).toEqual(["TEAM_CHAT_MENTION"])
        expect(await notices("dealOwner")).toEqual([])
    })

    it("ignores a mention of someone outside the group, and notifies once until read", async () => {
        await svc().from("notifications").delete().eq("reference_id", groupId)
        await rpc("outsider", "set_team_chat_mute", { p_group_id: groupId, p_muted: false })
        const one = await say("ordinary", "one", { p_mention_ids: [ids.dealOwner] })
        expect(one.data.metadata.mentions).toBeUndefined()
        await say("ordinary", "two")
        expect((await notices("outsider")).map((n) => n.type)).toEqual(["TEAM_CHAT_MESSAGE"])
        expect(await notices("dealOwner")).toEqual([])
    })

    it("replies, reacts and unsends, and searches only what the person may read", async () => {
        const first = (await say("ordinary", "spare key is in the drawer")).data
        const reply = await say("outsider", "thanks", { p_reply_to: first.id })
        expect(reply.data.metadata.replyTo).toMatchObject({ id: first.id, content: "spare key is in the drawer" })

        expect((await rpc("outsider", "react_team_chat_message", { p_message_id: first.id, p_emoji: "👍" })).data).toEqual({ "👍": [ids.outsider] })
        expect((await rpc("dealOwner", "react_team_chat_message", { p_message_id: first.id, p_emoji: "👍" })).error).not.toBeNull()
        expect((await notices("ordinary")).filter((n) => n.type === "TEAM_CHAT_REACTION")).toHaveLength(1)

        const find = async (who) => (await (await clientFor(who)).from("team_chat_messages").select("id").eq("group_id", groupId).ilike("content", "%spare key%")).data
        expect(await find("outsider")).toHaveLength(1)
        expect(await find("dealOwner")).toEqual([])

        expect((await rpc("outsider", "unsend_team_chat_message", { p_message_id: first.id })).error?.message).toMatch(/your own/)
        expect((await rpc("ordinary", "unsend_team_chat_message", { p_message_id: first.id })).error).toBeNull()
        const { data } = await svc().from("team_chat_messages").select("content, metadata").eq("id", reply.data.id).single()
        expect(data.metadata.replyTo.content).toBe("Message removed")
    })
})

describe("turned off", () => {
    it("keeps the messages and refuses every write", async () => {
        const kept = await read("ordinary")
        const mine = (await say("ordinary", "last word")).data
        expect((await turn("superAdmin", false)).error).toBeNull()
        expect(await read("ordinary")).toEqual([...kept, "last word"])
        expect((await say("ordinary", "hello?")).error?.message).toMatch(/is off/)
        expect((await rpc("ordinary", "react_team_chat_message", { p_message_id: mine.id, p_emoji: "👍" })).error?.message).toMatch(/is off/)
        expect((await rpc("ordinary", "unsend_team_chat_message", { p_message_id: mine.id })).error?.message).toMatch(/is off/)
        const upload = await (await clientFor("ordinary")).storage.from("team-chat-files").upload(`${groupId}/${crypto.randomUUID()}/y.txt`, new Blob(["y"]))
        expect(upload.error).not.toBeNull()
        expect(await listed("ordinary")).toMatchObject({ status: "off" })
    })
})
