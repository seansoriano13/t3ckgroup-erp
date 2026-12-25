/**
 * #1853 (spec #1830, ADR 0064): the old access switches are gone. What took over from them:
 * `full_access` for other people's rows, `access_simulate` for the staging role switcher, the
 * engine's own memory of what it last acted on, and the guards that used to read a switch.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient, sql } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD, anonymousClient } from "./support/cast.js"
import { tryUpdate, RLS_VIOLATION } from "./support/access.js"
import { setStartingGroups } from "../../../scripts/lib/accessGroups.mjs"
import { inSuperAdminGroup } from "../../../supabase/functions/_shared/superAdminGroup.ts"

const PEOPLE = {
    admin: { is_super_admin: true },
    hr: { is_hr: true },
    buyer: { has_purchasing_flow: true },
    boss: { is_super_admin: true },
    simulator: { is_role_simulator: true },
    plain: {},
}
const email = (key) => `retire-${key}@${FIXTURE_DOMAIN}`
const ids = {}
const clients = {}
const groups = {}

async function cleanUp() {
    const mine = `select id from public.employees where email like 'retire-%'`
    await sql().query(`delete from public.purchase_requests where created_by in (${mine})`)
    // A new request opens an approval in its maker's name.
    await sql().query(`delete from public.approval_answers where approval_id in (select id from public.approvals where opened_by in (${mine}))`)
    await sql().query(`delete from public.approvals where opened_by in (${mine})`)
    await sql().query(`delete from public.system_audit_logs where author_id in (${mine})`)
    await sql().query(`delete from public.access_log where employee_id in (${mine}) or actor_id in (${mine})`)
    await sql().query(`delete from public.employees where email like 'retire-%'`)
    await sql().query(`delete from public.access_groups where name like 'Retire: %'`)
    const svc = serviceClient()
    const { data } = await svc.auth.admin.listUsers({ page: 1, perPage: 500 })
    for (const u of data.users.filter((u) => u.email?.startsWith("retire-"))) await svc.auth.admin.deleteUser(u.id)
}

async function makeGroup(name, rights) {
    const { data, error } = await clients.admin.rpc("access_save_group", { p_group: null, p_name: `Retire: ${name}`, p_rights: rights })
    if (error) throw new Error(error.message)
    return data
}
const change = (actor, who, add, remove = []) =>
    clients[actor].rpc("access_change_person_groups", { p_employee: ids[who], p_add: add, p_remove: remove })

beforeAll(async () => {
    await cleanUp()
    const svc = serviceClient()
    for (const [key, extra] of Object.entries(PEOPLE)) {
        const { data, error } = await svc.auth.admin.createUser({ email: email(key), password: CAST_PASSWORD, email_confirm: true })
        if (error) throw new Error(`Creating auth user ${key}: ${error.message}`)
        ids[key] = data.user.id
        await svc.from("employees").insert({
            id: data.user.id, email: email(key), name: `Retire ${key}`, department: "OPERATIONS", role: "TEST",
            employment_status: "Regular", has_task_flow: false, ...extra,
        }).throwOnError()
        clients[key] = createClient(API_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
        const signedIn = await clients[key].auth.signInWithPassword({ email: email(key), password: CAST_PASSWORD })
        if (signedIn.error) throw new Error(`Signing in ${key}: ${signedIn.error.message}`)
    }
    const { rows } = await sql().query(`select key, id from public.access_groups where key is not null`)
    for (const row of rows) groups[row.key] = row.id
}, 60_000)

afterAll(cleanUp)

describe("what a person holds, on somebody else's row", () => {
    const read = (client, who) => client.from("employees").select("name, accessRights:full_access").eq("id", ids[who]).single()

    it("says the rights held in full, to any signed-in person", async () => {
        expect((await read(clients.plain, "hr")).data.accessRights).toEqual({ hr: "full" })
        expect((await read(clients.plain, "plain")).data.accessRights).toEqual({})
    })

    it("comes with an embedded person too", async () => {
        const { data, error } = await clients.hr
            .from("system_audit_logs")
            .insert({ author_id: ids.hr, type: "SYSTEM", entity_type: "EMPLOYEE", entity_id: ids.plain, content: "retire" })
            .select("author:employees(name, accessRights:full_access)")
            .single()
        expect(error).toBeNull()
        expect(data.author.accessRights).toEqual({ hr: "full" })
    })

    it("leaves View only out", async () => {
        const view = await makeGroup("Finance view", { finance: "view" })
        expect((await change("admin", "plain", [view])).error).toBeNull()
        expect((await read(clients.hr, "plain")).data.accessRights).toEqual({})
        expect((await change("admin", "plain", [], [view])).error).toBeNull()
    })

    it("is not for a visitor", async () => {
        expect((await read(anonymousClient(), "hr")).error).toBeTruthy()
    })
})

describe("the engine's memory", () => {
    it("is for nobody signed in", async () => {
        for (const who of ["admin", "plain"]) {
            expect((await clients[who].from("access_last_synced").select("*")).error?.code).toBe(RLS_VIOLATION)
        }
    })

    it("keeps a Buyer on their request when one group replaces another that gives the same", async () => {
        const { rows: [request] } = await sql().query(
            `insert into public.purchase_requests (created_by, buyer_id, title) values ($1, $2, 'Retire: rope') returning id`,
            [ids.plain, ids.buyer],
        )
        const buyerOf = async () =>
            (await sql().query(`select buyer_id from public.purchase_requests where id = $1`, [request.id])).rows[0].buyer_id

        const second = await makeGroup("Buying", { purchasing: "full", retail: "full" })
        expect((await change("admin", "buyer", [second], [groups.purchasing])).error).toBeNull()
        expect(await buyerOf()).toBe(ids.buyer)

        expect((await change("admin", "buyer", [groups.sales])).error).toBeNull()
        expect(await buyerOf()).toBe(ids.buyer)

        // The last group that gives it: back in the queue, as when the switch went off.
        expect((await change("admin", "buyer", [], [second])).error).toBeNull()
        expect(await buyerOf()).toBeNull()
    })
})

describe("the role switcher", () => {
    const simulate = (who, hr, admin) => clients[who].rpc("access_simulate", { p_hr: hr, p_super_admin: admin })
    const mine = async (who) => (await clients[who].rpc("my_access")).data

    it("joins and leaves HR and Super Admin for a role simulator", async () => {
        expect((await simulate("simulator", true, true)).error).toBeNull()
        expect(await mine("simulator")).toEqual({ hr: "full", super_admin: "full" })
        expect((await simulate("simulator", true, false)).error).toBeNull()
        expect(await mine("simulator")).toEqual({ hr: "full" })
        expect((await simulate("simulator", false, false)).error).toBeNull()
        expect(await mine("simulator")).toEqual({})
    })

    it("refuses everyone else, a Super Admin included", async () => {
        for (const who of ["plain", "hr", "admin"]) {
            expect([who, (await simulate(who, true, true)).error?.code]).toEqual([who, RLS_VIOLATION])
        }
        expect(await mine("plain")).toEqual({})
        expect((await anonymousClient().rpc("access_simulate", { p_hr: true, p_super_admin: true })).error?.code).toBe(RLS_VIOLATION)
    })
})

describe("the scripts that make test people", () => {
    const mine = async (who) => (await clients[who].rpc("my_access")).data

    it("put a person in exactly the starting groups named", async () => {
        await setStartingGroups(sql(), ids.plain, ["sales", "finance"])
        expect(await mine("plain")).toEqual({ sales: "full", finance: "full" })
        await setStartingGroups(sql(), ids.plain, ["sales"])
        expect(await mine("plain")).toEqual({ sales: "full" })
        await setStartingGroups(sql(), ids.plain)
        expect(await mine("plain")).toEqual({})
    })

    it("refuse a right that has no starting group", async () => {
        await expect(setStartingGroups(sql(), ids.plain, ["salse"])).rejects.toThrow("salse")
    })
})

describe("issuing a password (manage-employee-password)", () => {
    it("knows a Super Admin by their groups, deleted or not", async () => {
        const isGuarded = (who) => inSuperAdminGroup(serviceClient(), ids[who])
        expect([await isGuarded("boss"), await isGuarded("hr"), await isGuarded("plain")]).toEqual([true, false, false])
        await serviceClient().from("employees").update({ is_deleted: true }).eq("id", ids.boss).throwOnError()
        expect(await isGuarded("boss")).toBe(true)
        await serviceClient().from("employees").update({ is_deleted: false }).eq("id", ids.boss).throwOnError()
    })

    it("fails rather than answering no when the groups cannot be read", async () => {
        await expect(inSuperAdminGroup(anonymousClient(), ids.boss)).rejects.toThrow("could not be read")
    })
})

describe("a Super Admin's sign-in email", () => {
    const taken = { email: `retire-taken@${FIXTURE_DOMAIN}` }

    it("is not HR's to change, not even once the Super Admin is deleted", async () => {
        expect((await tryUpdate(clients.hr, "employees", ids.boss, taken)).code).toBe(RLS_VIOLATION)

        // Deleted, they hold nothing; brought back, the new address would be a Super Admin's.
        await serviceClient().from("employees").update({ is_deleted: true }).eq("id", ids.boss).throwOnError()
        expect((await tryUpdate(clients.hr, "employees", ids.boss, taken)).code).toBe(RLS_VIOLATION)
        expect((await tryUpdate(clients.hr, "employees", ids.boss, { ...taken, is_deleted: false })).code).toBe(RLS_VIOLATION)
    })

    it("is still a Super Admin's to change, and HR's for anybody else", async () => {
        expect((await tryUpdate(clients.hr, "employees", ids.plain, { email: `retire-moved@${FIXTURE_DOMAIN}` })).affected).toBe(1)
        expect((await tryUpdate(clients.admin, "employees", ids.boss, { email: `retire-boss2@${FIXTURE_DOMAIN}` })).affected).toBe(1)
    })
})
