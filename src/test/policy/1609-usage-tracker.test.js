/**
 * Usage tracker (#1609, spec #1596): the database rules.
 *
 * record_page_visits() writes the caller's own rows only and adds to the day's counts; nobody writes the
 * table directly; only Super Admin reads the table or usage_overview(); page_visits_cleanup() deletes rows
 * older than 90 days and is not callable by signed-in people.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { RLS_VIOLATION } from "./support/access.js"

const svc = () => serviceClient()
const DAY = 86_400_000
const manilaDay = (offsetDays = 0) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * DAY))

const record = async (who, rows) => (await clientFor(who)).rpc("record_page_visits", { p_visits: rows })
const rowsOf = async (personKey) => (await svc().from("page_visits").select("*").eq("person_id", ids[personKey])).data ?? []

const wipe = async () => {
    await svc().from("page_visits").delete().in("person_id", [ids.ordinary, ids.outsider])
}

beforeAll(async () => {
    await ensureCastLoaded()
})
beforeEach(wipe)
afterAll(wipe)

describe("record_page_visits", () => {
    it("writes one row per page for today, for the caller only", async () => {
        const { error } = await record("ordinary", [{ page: "IPAS", visits: 2 }, { page: "My Tasks", visits: 1 }])
        expect(error).toBeNull()
        const mine = await rowsOf("ordinary")
        expect(mine.map((r) => r.page).sort()).toEqual(["IPAS", "My Tasks"])
        expect(mine.every((r) => r.day === manilaDay())).toBe(true)
        expect(await rowsOf("outsider")).toEqual([])
    })

    it("adds to the day's count and keeps the first visit time", async () => {
        await record("ordinary", [{ page: "IPAS", visits: 2 }])
        const first = (await rowsOf("ordinary"))[0]
        await record("ordinary", [{ page: "IPAS", visits: 3 }])
        const rows = await rowsOf("ordinary")
        expect(rows.length).toBe(1)
        expect(rows[0].visits).toBe(5)
        expect(rows[0].first_at).toBe(first.first_at)
        expect(new Date(rows[0].last_at).getTime()).toBeGreaterThanOrEqual(new Date(first.last_at).getTime())
    })

    it("cannot name another person: a person field in the batch is ignored", async () => {
        await record("ordinary", [{ page: "IPAS", visits: 1, person_id: ids.outsider }])
        expect((await rowsOf("outsider")).length).toBe(0)
        expect((await rowsOf("ordinary")).length).toBe(1)
    })

    it("refuses a batch over 40 pages, and skips names that are not plain page names", async () => {
        const many = Array.from({ length: 41 }, (_, i) => ({ page: `Page ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, visits: 1 }))
        expect((await record("ordinary", many)).error).not.toBeNull()
        const { error } = await record("ordinary", [
            { page: "/purchasing/ipas/abc", visits: 1 },
            { page: "IPAS S07696", visits: 1 },
            { page: "x".repeat(61), visits: 1 },
            { page: "IPAS?search=acme", visits: 1 },
            { page: "Calendar", visits: 1 },
        ])
        expect(error).toBeNull()
        expect((await rowsOf("ordinary")).map((r) => r.page)).toEqual(["Calendar"])
    })

    it("gives anyone not signed in nothing", async () => {
        const { error } = await anonymousClient().rpc("record_page_visits", { p_visits: [{ page: "IPAS", visits: 1 }] })
        expect(error).not.toBeNull()
    })
})

describe("page_visits table", () => {
    it("takes no direct writes from a signed-in person", async () => {
        const client = await clientFor("ordinary")
        const ins = await client.from("page_visits").insert({ person_id: ids.ordinary, page: "IPAS", day: manilaDay() })
        expect(ins.error).not.toBeNull()
        expect([RLS_VIOLATION, "42501"]).toContain(ins.error.code)
        await record("ordinary", [{ page: "IPAS", visits: 1 }])
        const upd = await client.from("page_visits").update({ visits: 999 }).eq("person_id", ids.ordinary).select()
        expect(upd.data ?? []).toEqual([])
        const del = await client.from("page_visits").delete().eq("person_id", ids.ordinary).select()
        expect(del.data ?? []).toEqual([])
        expect((await rowsOf("ordinary"))[0].visits).toBe(1)
    })

    it("is read by Super Admin only", async () => {
        await record("ordinary", [{ page: "IPAS", visits: 1 }])
        const sa = await (await clientFor("superAdmin")).from("page_visits").select("person_id").eq("person_id", ids.ordinary)
        expect(sa.data.length).toBe(1)
        for (const who of ["ordinary", "hr", "head"]) {
            const r = await (await clientFor(who)).from("page_visits").select("person_id")
            expect(r.data ?? []).toEqual([])
        }
        const anon = await anonymousClient().from("page_visits").select("person_id")
        expect(anon.data ?? []).toEqual([])
    })
})

describe("usage_overview", () => {
    const range = { p_from: manilaDay(-6), p_to: manilaDay() }

    it("is Super Admin only", async () => {
        for (const who of ["ordinary", "hr", "head"]) {
            const { error } = await (await clientFor(who)).rpc("usage_overview", range)
            expect(error?.code, who).toBe("42501")
        }
        expect((await anonymousClient().rpc("usage_overview", range)).error).not.toBeNull()
    })

    it("counts active people per day and pages, and lists people with no visits", async () => {
        await record("ordinary", [{ page: "IPAS", visits: 3 }])
        await record("outsider", [{ page: "IPAS", visits: 2 }, { page: "Calendar", visits: 1 }])
        const { data, error } = await (await clientFor("superAdmin")).rpc("usage_overview", range)
        expect(error).toBeNull()
        expect(data.days.length).toBe(7)
        const today = data.days.find((d) => d.day === manilaDay())
        expect(today.people).toBeGreaterThanOrEqual(2)
        expect(today.person_ids).toEqual(expect.arrayContaining([ids.ordinary, ids.outsider]))
        const ipas = data.pages.find((p) => p.page === "IPAS")
        expect(ipas.visits).toBeGreaterThanOrEqual(5)
        expect(ipas.people).toBeGreaterThanOrEqual(2)
        const person = (id) => data.people.find((p) => p.id === id)
        expect(person(ids.ordinary).last_online).not.toBeNull()
        expect(person(ids.ordinary).visits).toBe(3)
        // Someone with no visits is still listed.
        expect(person(ids.head).last_online).toBeNull()
        expect(person(ids.head).visits).toBe(0)
    })

    it("refuses a range over 90 days or backwards", async () => {
        const sa = await clientFor("superAdmin")
        expect((await sa.rpc("usage_overview", { p_from: manilaDay(-90), p_to: manilaDay() })).error).not.toBeNull()
        expect((await sa.rpc("usage_overview", { p_from: manilaDay(-89), p_to: manilaDay() })).error).toBeNull()
        expect((await sa.rpc("usage_overview", { p_from: manilaDay(), p_to: manilaDay(-1) })).error).not.toBeNull()
    })
})

describe("page_visits_cleanup", () => {
    it("deletes rows older than 90 days and keeps newer ones", async () => {
        const mk = (offset, page) => ({ person_id: ids.ordinary, page, day: manilaDay(offset), visits: 1 })
        const { error } = await svc().from("page_visits").insert([mk(-91, "Old"), mk(-120, "Older"), mk(-90, "Edge"), mk(-30, "Recent"), mk(0, "Today")])
        expect(error).toBeNull()
        const { error: runError } = await svc().rpc("page_visits_cleanup")
        expect(runError).toBeNull()
        expect((await rowsOf("ordinary")).map((r) => r.page).sort()).toEqual(["Edge", "Recent", "Today"])
    })

    it("cannot be run by a signed-in person", async () => {
        expect((await (await clientFor("superAdmin")).rpc("page_visits_cleanup")).error).not.toBeNull()
        expect((await anonymousClient().rpc("page_visits_cleanup")).error).not.toBeNull()
    })
})
