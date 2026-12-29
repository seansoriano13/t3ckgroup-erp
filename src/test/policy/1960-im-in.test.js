/**
 * "I'm in" (#1960, spec #1956): a team moves into its new chat together.
 *   - Only a Super Admin asks, with a number no larger than the group and a deadline ahead.
 *   - Nobody can read who answered; a person gets the total and their own answer.
 *   - It opens once, when enough agree, and everybody gets the same notice.
 *   - Leaving takes the answer away; a newcomer may answer; a passed deadline starts over.
 *   - The history names the one who asked and no answerer.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql, API_URL, ANON_KEY } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

let groupId

const PEOPLE = ["ordinary", "support", "dealOwner"]
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString()
const join = (who) => svc().from("employee_group_members").insert({ group_id: groupId, employee_id: ids[who] })
const leave = (who) => svc().from("employee_group_members").delete().eq("group_id", groupId).eq("employee_id", ids[who])
const ask = (needed, deadline = inDays(3), who = "superAdmin") =>
    rpc(who, "ask_team_chat", { p_group_id: groupId, p_needed: needed, p_deadline: deadline })
const answer = (who, isIn = true) => rpc(who, "answer_team_chat_ask", { p_group_id: groupId, p_in: isIn })
const asked = async (who) => {
    const { data, error } = await rpc(who, "get_team_chat_asks")
    if (error) throw new Error(error.message)
    return data.find((a) => a.group_id === groupId)
}
const listed = async (who) => (await rpc(who, "get_my_team_chats")).data.find((c) => c.entity_id === groupId)
const history = async () =>
    (await svc().from("system_audit_logs").select("author_id, content, metadata").eq("entity_id", groupId).order("created_at")).data
const events = async () => (await history()).map((h) => h.metadata.event)
const notices = async (type) =>
    (await svc().from("notifications").select("recipient_id, sender_id, title, message").eq("reference_id", groupId).eq("type", type)).data
const chat = async () => (await svc().from("team_chats").select("*").eq("group_id", groupId).maybeSingle()).data
const answers = async () => (await sql().query("select 1 from public.team_chat_answers where group_id = $1", [groupId])).rowCount
const passDeadline = () => sql().query("update public.team_chats set ask_deadline = now() - interval '1 minute' where group_id = $1", [groupId])
const clear = async () => {
    await svc().from("team_chats").delete().eq("group_id", groupId)
    await svc().from("notifications").delete().eq("reference_id", groupId)
    await svc().from("system_audit_logs").delete().eq("entity_id", groupId)
}

beforeAll(async () => {
    await ensureCastLoaded()
    const group = await svc().from("employee_groups").insert({ name: `${MARKER} Boat team`, created_by: ids.superAdmin }).select("id").single()
    if (group.error) throw new Error(group.error.message)
    groupId = group.data.id
})

beforeEach(async () => {
    await clear()
    await leave("outsider")
    for (const who of PEOPLE) await join(who)
})

afterAll(async () => {
    await clear()
    await svc().from("employee_groups").delete().eq("id", groupId)
})

describe("asking", () => {
    it("is for Super Admins, with a number the group can reach and a deadline ahead", async () => {
        expect((await ask(2, inDays(3), "ordinary")).error?.message).toMatch(/Super Admin/)
        expect((await ask(4)).error?.message).toMatch(/larger than the group, which has 3 now/)
        expect((await ask(0)).error?.message).toMatch(/At least one/)
        expect((await ask(2, inDays(-1))).error?.message).toMatch(/still ahead/)
        expect(await chat()).toBeNull()

        expect((await ask(2)).error).toBeNull()
        expect((await ask(2)).error?.message).toMatch(/already being asked/)
        expect(await history()).toEqual([
            expect.objectContaining({ author_id: ids.superAdmin, metadata: expect.objectContaining({ event: "TEAM_CHAT_ASKED", from: "off", to: "asking", needed: 2 }) }),
        ])
        expect((await notices("TEAM_CHAT_ASK")).map((n) => n.recipient_id).sort()).toEqual(PEOPLE.map((p) => ids[p]).sort())
    })

    it("lists the chat for members, takes no message yet and tells them the total only", async () => {
        await ask(2)
        expect(await listed("ordinary")).toMatchObject({ status: "asking" })
        expect((await rpc("ordinary", "post_team_chat_message", { p_group_id: groupId, p_content: "early" })).error?.message).toMatch(/not open yet/)
        expect((await rpc("ordinary", "team_chat_can_post", { p_group_id: groupId })).data).toBe(false)

        await answer("ordinary")
        expect(await asked("ordinary")).toMatchObject({ needed: 2, answered: 1, members: 3, mine: true, can_answer: true })
        expect(await asked("support")).toMatchObject({ answered: 1, mine: false })
        expect(await asked("superAdmin")).toMatchObject({ answered: 1, mine: false, can_answer: false })
        expect(await asked("outsider")).toBeUndefined()
        expect(Object.keys(await asked("support")).sort()).toEqual(["answered", "can_answer", "deadline", "group_id", "members", "mine", "needed"])
    })
})

describe("who answered", () => {
    it("can be read by no role", async () => {
        await ask(3)
        await answer("ordinary")
        const anon = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } })
        const clients = [anon, svc()]
        for (const who of ["ordinary", "support", "superAdmin", "hr", "outsider"]) clients.push(await clientFor(who))
        for (const client of clients) {
            const read = await client.from("team_chat_answers").select("*")
            expect(read.error?.code).toBe("42501")
            expect(read.data).toBeNull()
            const counted = await client.from("team_chat_answers").select("*", { count: "exact", head: true }).eq("employee_id", ids.ordinary)
            expect(counted.error).not.toBeNull()
        }
        // The helpers behind the total are closed.
        for (const who of ["ordinary", "superAdmin"]) {
            expect((await rpc(who, "_team_chat_answer_count", { p_group_id: groupId })).error).not.toBeNull()
            expect((await rpc(who, "close_lapsed_team_chat_asks")).error).not.toBeNull()
        }
    })

    it("can be answered by members only, and only for themselves", async () => {
        await ask(3)
        for (const who of ["outsider", "superAdmin"]) {
            expect((await answer(who)).error?.message).toMatch(/Only members/)
        }
        expect(await answers()).toBe(0)
    })

    it("leaves no name in the history, the notices or the chat's row", async () => {
        await ask(2)
        const before = await chat()
        await answer("ordinary")
        // An answer changes nothing anybody can read but the total.
        expect(await chat()).toEqual(before)
        expect(await events()).toEqual(["TEAM_CHAT_ASKED"])
        await answer("support")

        const opened = (await history()).at(-1)
        expect(opened).toMatchObject({ author_id: null, metadata: { event: "TEAM_CHAT_ON", from: "asking", to: "on" } })
        expect(Object.keys(opened.metadata).sort()).toEqual(["event", "from", "to"])
        expect(await chat()).toMatchObject({ state: "on", changed_by: null })

        const told = await notices("TEAM_CHAT_OPENED")
        expect(told.map((n) => n.recipient_id).sort()).toEqual(PEOPLE.map((p) => ids[p]).sort())
        expect(new Set(told.map((n) => JSON.stringify([n.sender_id, n.title, n.message]))).size).toBe(1)
        expect(told[0].sender_id).toBeNull()
        expect(await answers()).toBe(0)
    })
})

describe("answering", () => {
    it("can be taken back until it opens, not after", async () => {
        await ask(2)
        await answer("ordinary")
        await answer("ordinary")
        expect(await asked("ordinary")).toMatchObject({ answered: 1, mine: true })
        expect((await answer("ordinary", false)).data).toBe("asking")
        expect(await asked("ordinary")).toMatchObject({ answered: 0, mine: false })
        await answer("ordinary")
        expect((await answer("support")).data).toBe("on")
        expect((await answer("support", false)).data).toBe("on")
        expect(await chat()).toMatchObject({ state: "on" })
    })

    it("opens once when two tap at the same second", async () => {
        await ask(2)
        await answer("ordinary")
        await clientFor("support")
        await clientFor("dealOwner")
        const both = await Promise.all([answer("support"), answer("dealOwner")])
        expect(both.map((r) => r.error)).toEqual([null, null])
        expect(both.map((r) => r.data)).toEqual(["on", "on"])
        expect((await events()).filter((e) => e === "TEAM_CHAT_ON")).toHaveLength(1)
        expect(await notices("TEAM_CHAT_OPENED")).toHaveLength(3)
    })

    it("drops the answer of someone who leaves, also if they come back", async () => {
        await ask(3)
        await answer("ordinary")
        await answer("support")
        await leave("support")
        expect(await asked("ordinary")).toMatchObject({ answered: 1, members: 2 })
        expect(await answers()).toBe(1)
        await join("support")
        expect(await asked("support")).toMatchObject({ answered: 1, mine: false })
    })

    it("takes the answer of someone who joins while it is asked", async () => {
        await ask(2)
        await answer("ordinary")
        await join("outsider")
        expect(await listed("outsider")).toMatchObject({ status: "asking" })
        expect((await answer("outsider")).data).toBe("on")
        expect((await notices("TEAM_CHAT_OPENED")).map((n) => n.recipient_id)).toContain(ids.outsider)
    })
})

describe("the deadline", () => {
    it("changes nothing when it passes, and asking again starts from zero", async () => {
        await ask(2)
        await answer("ordinary")
        await passDeadline()

        expect(await asked("ordinary")).toBeUndefined()
        // Never open and nothing to read: not listed.
        expect(await listed("ordinary")).toBeUndefined()
        expect((await answer("support")).data).toBe("off")
        expect(await chat()).toMatchObject({ state: "off" })
        expect(await answers()).toBe(0)
        expect(await events()).toEqual(["TEAM_CHAT_ASKED", "TEAM_CHAT_ASK_LAPSED"])
        expect((await history()).at(-1).author_id).toBeNull()

        expect((await ask(2)).error).toBeNull()
        expect(await asked("ordinary")).toMatchObject({ answered: 0, mine: false })
    })

    it("is written down once by the daily job when nobody else has", async () => {
        const { rows } = await sql().query("select 1 from cron.job where jobname = 'team-chat-ask-deadline'")
        expect(rows).toHaveLength(1)
        await ask(2)
        await passDeadline()
        expect((await svc().rpc("close_lapsed_team_chat_asks")).error).toBeNull()
        await svc().rpc("close_lapsed_team_chat_asks")
        expect(await events()).toEqual(["TEAM_CHAT_ASKED", "TEAM_CHAT_ASK_LAPSED"])
    })
})

describe("opening without waiting", () => {
    it("is still a Super Admin's to do, and tells those who were asked", async () => {
        await ask(3)
        await answer("ordinary")
        expect((await rpc("ordinary", "set_team_chat", { p_group_id: groupId, p_on: true })).error?.message).toMatch(/Super Admin/)
        expect((await rpc("superAdmin", "set_team_chat", { p_group_id: groupId, p_on: true })).data).toBe("on")
        expect(await chat()).toMatchObject({ state: "on", ask_needed: null, ask_deadline: null })
        expect(await answers()).toBe(0)
        expect((await history()).at(-1)).toMatchObject({ author_id: ids.superAdmin, metadata: { from: "asking", to: "on" } })
        expect(await notices("TEAM_CHAT_OPENED")).toHaveLength(3)
        expect((await ask(2)).error?.message).toMatch(/already open/)
    })
})
