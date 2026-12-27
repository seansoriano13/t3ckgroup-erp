/**
 * Release reels, the people side (ADR 0030, amendment 2026-12-27): the database rules.
 *
 *   everyone reads comments; nobody writes a table directly; every function writes as the caller
 *   a mention, a reply and a new comment each tell the right people, once, and never the author
 *   only the author or a Super Admin takes a comment down, and its words leave the notices too
 *   a view only grows; views and offers are read by Super Admin only
 */
import { randomUUID } from "node:crypto"
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const REEL = "test-reel"
const rows = async (text, params) => (await sql().query(text, params)).rows
const rpc = async (who, name, args) => {
    const client = who === "anon" ? anonymousClient() : await clientFor(who)
    const { data, error } = await client.rpc(name, args)
    return error ? { code: error.code, message: error.message } : { ok: true, data }
}
const comment = async (who, content, { parent = null, mentions = [] } = {}) =>
    rpc(who, "add_release_reel_comment", { p_reel: REEL, p_content: content, p_parent: parent, p_mentions: mentions.map((m) => ids[m]) })
const view = (who, id, extra = {}) =>
    rpc(who, "record_release_reel_view", { p_view: id, p_reel: REEL, p_source: "link", p_seconds: 1, p_parts: 1, ...extra })
const noticesOf = (who) =>
    rows("select type, message, reference_id from public.notifications where recipient_id = $1 and type like 'REEL_%' order by type", [ids[who]])
const nameOf = async (who) => (await rows("select name from public.employees where id = $1", [ids[who]]))[0].name

const wipe = async () => {
    for (const t of ["comments", "saves", "shares", "views", "offers"]) await sql().query(`delete from public.release_reel_${t} where reel_id = $1`, [REEL])
    await sql().query("delete from public.notifications where type like 'REEL_%'")
}
beforeAll(ensureCastLoaded)
beforeEach(wipe)
afterAll(wipe)

describe("comments", () => {
    it("are read by any active employee, and written only through the function, as the caller", async () => {
        const { data: id } = await comment("ordinary", "  Does it count half days?  ")
        const client = await clientFor("outsider")
        const read = await client.from("release_reel_comments").select("author_id, content, parent_id").eq("id", id)
        expect(read.data).toEqual([{ author_id: ids.ordinary, content: "Does it count half days?", parent_id: null }])
        const direct = await client.from("release_reel_comments").insert({ reel_id: REEL, author_id: ids.ordinary, content: "Not mine" })
        expect(direct.error).not.toBeNull()
        const change = await client.from("release_reel_comments").update({ content: "Changed" }).eq("id", id)
        expect(change.error).not.toBeNull()
        expect((await comment("anon", "Hello")).ok).toBeUndefined()
        expect((await comment("deleted", "Hello")).ok).toBeUndefined()
    })

    it("refuse nothing at all, and more than 1000 characters", async () => {
        expect((await comment("ordinary", " \n\t ")).message).toMatch(/Write something/)
        expect((await comment("ordinary", "x".repeat(1001))).message).toMatch(/under 1000/)
    })

    it("keep one level of replies, on the same reel", async () => {
        const { data: first } = await comment("ordinary", "First")
        const { data: reply } = await comment("outsider", "Reply", { parent: first })
        const { data: deeper } = await comment("ordinary", "Reply to the reply", { parent: reply })
        expect(await rows("select parent_id from public.release_reel_comments where id = any($1)", [[reply, deeper]])).toEqual([{ parent_id: first }, { parent_id: first }])
        const elsewhere = await rpc("ordinary", "add_release_reel_comment", { p_reel: "another-reel", p_content: "Hm", p_parent: first })
        expect(elsewhere.message).toMatch(/not there any more/)
    })

    it("tell the people who answer questions about a new comment, and the thread about a reply", async () => {
        const { data: first } = await comment("ordinary", "How do I start?")
        expect((await noticesOf("superAdmin")).map((n) => n.type)).toEqual(["REEL_COMMENT"])
        expect(await noticesOf("ordinary")).toEqual([])
        const { data: reply } = await comment("superAdmin", "Tap File Time Off.", { parent: first })
        expect(await noticesOf("ordinary")).toEqual([{ type: "REEL_REPLY", message: "Tap File Time Off.", reference_id: `${REEL}~${reply}` }])
        await comment("ordinary", "Thanks!", { parent: first })
        expect((await noticesOf("superAdmin")).map((n) => n.type)).toEqual(["REEL_COMMENT", "REEL_REPLY"])
    })

    it("tell someone mentioned once, and only when their name is in the words", async () => {
        const name = await nameOf("outsider")
        const { data: first } = await comment("ordinary", `@${name} look at this`, { mentions: ["outsider", "head"] })
        expect((await noticesOf("outsider")).map((n) => n.type)).toEqual(["REEL_MENTION"])
        expect(await noticesOf("head")).toEqual([])
        const saved = await rows("select mentions from public.release_reel_comments where id = $1", [first])
        expect(saved[0].mentions).toEqual([{ id: ids.outsider, name }])
        await comment("outsider", "Nice", { parent: first })
        await comment("ordinary", `Right, @${name}`, { parent: first, mentions: ["outsider"] })
        expect((await noticesOf("outsider")).map((n) => n.type)).toEqual(["REEL_MENTION", "REEL_MENTION"])
    })

    it("are taken down by the author or a Super Admin only, with their words, and the row says who and when", async () => {
        const { data: id } = await comment("ordinary", "Oops, a secret")
        expect((await rpc("outsider", "remove_release_reel_comment", { p_id: id })).code).toBe("42501")
        expect((await rpc("ordinary", "remove_release_reel_comment", { p_id: id })).ok).toBe(true)
        const [row] = await rows("select content, removed_by, removed_at from public.release_reel_comments where id = $1", [id])
        expect(row.content).toBe("")
        expect(row.removed_by).toBe(ids.ordinary)
        expect(row.removed_at).not.toBeNull()
        expect((await noticesOf("superAdmin"))[0].message).toBe("Comment removed")
        const { data: second } = await comment("ordinary", "Another")
        expect((await rpc("superAdmin", "remove_release_reel_comment", { p_id: second })).ok).toBe(true)
    })
})

describe("saving, watching and sharing", () => {
    it("shows a person their own saves and finished reels, and everyone's comment count", async () => {
        await rpc("ordinary", "set_release_reel_saved", { p_reel: REEL, p_saved: true })
        await comment("outsider", "Good one")
        await view("ordinary", randomUUID(), { p_finished: true })
        const mine = (await rpc("ordinary", "my_release_reels")).data
        expect(mine.saved).toContain(REEL)
        expect(mine.watched).toContain(REEL)
        expect(mine.comments[REEL]).toBe(1)
        const other = (await rpc("outsider", "my_release_reels")).data
        expect(other.saved).not.toContain(REEL)
        expect(other.watched).not.toContain(REEL)
        await rpc("ordinary", "set_release_reel_saved", { p_reel: REEL, p_saved: false })
        expect((await rpc("ordinary", "my_release_reels")).data.saved).not.toContain(REEL)
        expect((await rows("select taken_back_at from public.release_reel_saves where reel_id = $1", [REEL]))[0].taken_back_at).not.toBeNull()
    })

    it("sends a reel to each coworker picked, never to yourself or someone who left", async () => {
        const { data } = await rpc("ordinary", "share_release_reel", {
            p_reel: REEL, p_title: "Holidays", p_people: [ids.outsider, ids.head, ids.ordinary, ids.deleted], p_note: "For your team",
        })
        expect(data).toBe(2)
        expect(await noticesOf("outsider")).toEqual([{ type: "REEL_SHARED", message: "Holidays: For your team", reference_id: REEL }])
        expect(await noticesOf("ordinary")).toEqual([])
        expect((await rpc("ordinary", "share_release_reel", { p_reel: REEL, p_title: "x", p_people: [ids.ordinary] })).message).toMatch(/at least one/)
    })

    it("keeps what a person did with a reel the ERP offered, and does not offer it again once put off", async () => {
        await rpc("ordinary", "record_release_reel_offer", { p_reel: REEL, p_place: "dashboard", p_answer: "shown" })
        expect((await rpc("ordinary", "my_release_reels")).data.put_off).not.toContain(REEL)
        await rpc("ordinary", "record_release_reel_offer", { p_reel: REEL, p_place: "dashboard", p_answer: "later" })
        expect((await rpc("ordinary", "my_release_reels")).data.put_off).toContain(REEL)
        expect((await rpc("ordinary", "record_release_reel_offer", { p_reel: REEL, p_place: "dashboard", p_answer: "maybe" })).ok).toBeUndefined()
    })
})

describe("how reels are watched", () => {
    it("a view only grows, and only its own person adds to it", async () => {
        const id = randomUUID()
        await view("ordinary", id, { p_seconds: 20, p_parts: 0b111, p_sound: true })
        await view("ordinary", id, { p_seconds: 5, p_parts: 0b1000 })
        await view("outsider", id, { p_seconds: 900, p_parts: 1023, p_finished: true })
        const [row] = await rows("select employee_id, seconds, parts, sound, finished from public.release_reel_views where id = $1", [id])
        expect(row).toEqual({ employee_id: ids.ordinary, seconds: 20, parts: 0b1111, sound: true, finished: false })
        expect((await view("ordinary", randomUUID(), { p_source: "elsewhere" })).ok).toBeUndefined()
    })

    it("is read by Super Admin only, tables included", async () => {
        await view("ordinary", randomUUID(), { p_seconds: 30, p_parts: 1023, p_finished: true })
        await view("ordinary", randomUUID(), { p_seconds: 10, p_parts: 1 })
        await rpc("ordinary", "record_release_reel_offer", { p_reel: REEL, p_place: "whats_new", p_answer: "watch" })
        await rpc("ordinary", "set_release_reel_saved", { p_reel: REEL, p_saved: true })
        for (const who of ["ordinary", "hr", "head"]) expect((await rpc(who, "release_reel_report")).code, who).toBe("42501")
        for (const t of ["saves", "shares", "views", "offers"]) {
            const { error } = await (await clientFor("ordinary")).from(`release_reel_${t}`).select("reel_id")
            expect(error, t).not.toBeNull()
        }
        const { data } = await rpc("superAdmin", "release_reel_report")
        const mine = data.watches.find((w) => w.reel === REEL)
        expect(mine).toMatchObject({ person: ids.ordinary, views: 2, seconds: 40, parts: 1023, finished: true })
        expect(data.offers.find((o) => o.reel === REEL)).toMatchObject({ place: "whats_new", watched: true, put_off: false })
        expect(data.counts.find((c) => c.reel === REEL)).toMatchObject({ comments: 0, saves: 1, shares: 0 })
        expect(data.sources.find((s) => s.reel === REEL)).toMatchObject({ source: "link", views: 2, people: 1 })
        expect(data.people.map((p) => p.id)).toContain(ids.outsider)
        const past = await rpc("superAdmin", "release_reel_report", { p_from: "2020-01-01", p_to: "2020-01-02" })
        expect(past.data.watches.filter((w) => w.reel === REEL)).toEqual([])
    })

    it("counts help tutorials apart from the reels, and a notice calls each by its name", async () => {
        const help = "help-test-tutorial"
        const clean = async () => {
            for (const t of ["comments", "views"]) await sql().query(`delete from public.release_reel_${t} where reel_id = $1`, [help])
        }
        await clean()
        expect((await view("ordinary", randomUUID(), { p_reel: help, p_source: "help" })).ok).toBe(true)
        expect((await view("ordinary", randomUUID(), { p_reel: help, p_source: "page_help" })).ok).toBe(true)
        await view("ordinary", randomUUID())
        const reelsIn = async (p_kind) => new Set((await rpc("superAdmin", "release_reel_report", { p_kind })).data.watches.map((w) => w.reel))
        const [release, tutorials] = [await reelsIn("release"), await reelsIn("help")]
        expect([release.has(REEL), release.has(help)]).toEqual([true, false])
        expect([tutorials.has(REEL), tutorials.has(help)]).toEqual([false, true])
        expect((await rpc("superAdmin", "release_reel_report", { p_kind: "everything" })).code).toBe("22023")

        await rpc("ordinary", "add_release_reel_comment", { p_reel: help, p_content: `@${await nameOf("head")} thanks`, p_parent: null, p_mentions: [ids.head] })
        const [notice] = await noticesOf("head")
        expect(notice.reference_id.startsWith(help)).toBe(true)
        expect((await rows("select title from public.notifications where recipient_id = $1 and type = 'REEL_MENTION'", [ids.head]))[0].title).toMatch(/mentioned you on a help video$/)
        await clean()
    })

    it("service role still cleans up", async () => {
        expect((await serviceClient().from("release_reel_views").select("id").limit(1)).error).toBeNull()
    })
})
