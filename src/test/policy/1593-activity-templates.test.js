/**
 * Activity templates (#1593, spec #1584), against real Postgres.
 *
 *   private templates: read, changed and removed by the owner alone
 *   shared templates: read by everyone; shared, changed and removed only by HR or a Super Admin
 *   a template is always added in the caller's own name
 *   the owner and the id never change
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const row = (owner, over = {}) => ({
    owner_id: ids[owner],
    name: `${MARKER} template`,
    activity_type: "ADMIN_TASK",
    purpose: `${MARKER} weekly sync`,
    length_minutes: 60,
    ...over,
})
const seed = async (owner, over = {}) => {
    const { data, error } = await svc().from("activity_templates").insert(row(owner, over)).select("id").single()
    if (error) throw new Error(error.message)
    return data.id
}
const exists = async (id) => {
    const { data } = await svc().from("activity_templates").select("id").eq("id", id)
    return data.length === 1
}
const asUser = async (who) => clientFor(who)

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("activity_templates").delete().like("name", `${MARKER}%`)
})

describe("who reads templates", () => {
    it("shows a private template to its owner only", async () => {
        const id = await seed("ordinary")
        const mine = await (await asUser("ordinary")).from("activity_templates").select("id").eq("id", id)
        expect(mine.data).toHaveLength(1)
        for (const who of ["outsider", "hr", "superAdmin"]) {
            const res = await (await asUser(who)).from("activity_templates").select("id").eq("id", id)
            expect(res.error).toBeNull()
            expect(res.data).toHaveLength(0)
        }
    })

    it("shows a shared template to everyone", async () => {
        const id = await seed("hr", { shared: true })
        for (const who of ["ordinary", "outsider", "hr", "superAdmin"]) {
            const res = await (await asUser(who)).from("activity_templates").select("id").eq("id", id)
            expect(res.data).toHaveLength(1)
        }
    })
})

describe("who adds and shares", () => {
    it("lets anyone add a private template in their own name", async () => {
        const res = await (await asUser("ordinary")).from("activity_templates").insert(row("ordinary")).select("id")
        expect(res.error).toBeNull()
        expect(res.data).toHaveLength(1)
    })

    it("refuses a template in someone else's name", async () => {
        const res = await (await asUser("ordinary")).from("activity_templates").insert(row("outsider")).select("id")
        expect(res.error).not.toBeNull()
    })

    it("refuses an ordinary employee adding a shared template", async () => {
        const res = await (await asUser("ordinary")).from("activity_templates").insert(row("ordinary", { shared: true })).select("id")
        expect(res.error).not.toBeNull()
    })

    it("lets HR and a Super Admin add a shared template", async () => {
        for (const who of ["hr", "superAdmin"]) {
            const res = await (await asUser(who)).from("activity_templates").insert(row(who, { shared: true })).select("id")
            expect(res.error).toBeNull()
            expect(res.data).toHaveLength(1)
        }
    })

    it("refuses an ordinary employee sharing their own template", async () => {
        const id = await seed("ordinary")
        const res = await (await asUser("ordinary")).from("activity_templates").update({ shared: true }).eq("id", id).select("id")
        expect(res.error).not.toBeNull()
        const { data } = await svc().from("activity_templates").select("shared").eq("id", id).single()
        expect(data.shared).toBe(false)
    })

    it("lets HR share their own private template", async () => {
        const id = await seed("hr")
        const res = await (await asUser("hr")).from("activity_templates").update({ shared: true }).eq("id", id).select("id")
        expect(res.error).toBeNull()
        expect(res.data).toHaveLength(1)
    })
})

describe("who changes and removes", () => {
    it("lets the owner change and remove a private template", async () => {
        const id = await seed("ordinary")
        const up = await (await asUser("ordinary")).from("activity_templates").update({ name: `${MARKER} renamed` }).eq("id", id).select("id")
        expect(up.data).toHaveLength(1)
        const del = await (await asUser("ordinary")).from("activity_templates").delete().eq("id", id).select("id")
        expect(del.data).toHaveLength(1)
        expect(await exists(id)).toBe(false)
    })

    it("lets nobody else change or remove a private template, not even HR", async () => {
        const id = await seed("ordinary")
        for (const who of ["outsider", "hr", "superAdmin"]) {
            const c = await asUser(who)
            const up = await c.from("activity_templates").update({ name: `${MARKER} hijack` }).eq("id", id).select("id")
            expect(up.data ?? []).toHaveLength(0)
            const del = await c.from("activity_templates").delete().eq("id", id).select("id")
            expect(del.data ?? []).toHaveLength(0)
        }
        expect(await exists(id)).toBe(true)
        const { data } = await svc().from("activity_templates").select("name").eq("id", id).single()
        expect(data.name).toBe(`${MARKER} template`)
    })

    it("lets any HR or Super Admin change and remove a shared template they do not own", async () => {
        const a = await seed("ordinary", { shared: true })
        const b = await seed("outsider", { shared: true })
        const up = await (await asUser("hr")).from("activity_templates").update({ name: `${MARKER} fixed` }).eq("id", a).select("id")
        expect(up.data).toHaveLength(1)
        const del = await (await asUser("superAdmin")).from("activity_templates").delete().eq("id", b).select("id")
        expect(del.data).toHaveLength(1)
        expect(await exists(b)).toBe(false)
    })

    it("refuses the owner changing or removing their shared template unless they are HR or a Super Admin", async () => {
        const id = await seed("ordinary", { shared: true })
        const c = await asUser("ordinary")
        const up = await c.from("activity_templates").update({ name: `${MARKER} mine` }).eq("id", id).select("id")
        expect(up.data ?? []).toHaveLength(0)
        const del = await c.from("activity_templates").delete().eq("id", id).select("id")
        expect(del.data ?? []).toHaveLength(0)
        expect(await exists(id)).toBe(true)
    })

    it("refuses an ordinary employee changing or removing someone else's shared template", async () => {
        const id = await seed("hr", { shared: true })
        const c = await asUser("outsider")
        const up = await c.from("activity_templates").update({ name: `${MARKER} nope` }).eq("id", id).select("id")
        expect(up.data ?? []).toHaveLength(0)
        const del = await c.from("activity_templates").delete().eq("id", id).select("id")
        expect(del.data ?? []).toHaveLength(0)
        expect(await exists(id)).toBe(true)
    })

    it("refuses HR making another person's shared template private again", async () => {
        const id = await seed("ordinary", { shared: true })
        const res = await (await asUser("hr")).from("activity_templates").update({ shared: false }).eq("id", id).select("id")
        expect(res.error).not.toBeNull()
        const { data } = await svc().from("activity_templates").select("shared").eq("id", id).single()
        expect(data.shared).toBe(true)
    })

    it("never lets the owner move a template to someone else", async () => {
        const id = await seed("ordinary")
        const res = await (await asUser("ordinary")).from("activity_templates").update({ owner_id: ids.outsider }).eq("id", id).select("id")
        expect(res.error).not.toBeNull()
        const { data } = await svc().from("activity_templates").select("owner_id").eq("id", id).single()
        expect(data.owner_id).toBe(ids.ordinary)
    })
})
