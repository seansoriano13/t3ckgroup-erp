/**
 * #1831 (spec #1830, ADR 0064): the access engine. Rights, Access Groups, who is
 * in each, and what it says about other people (`full_access`, #1853).
 *
 * Every question is asked by a signed-in person. The service role only seeds, and `sql()` only builds
 * what has no screen yet: a group of one's own (#1837).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient, sql } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD, anonymousClient } from "./support/cast.js"

const RIGHTS = [
    "bug_reports", "facilities", "finance", "flow_editor", "hr", "leave_management", "logistics",
    "purchasing", "retail", "sales", "super_admin", "task_flow",
]
/** key -> the switches the person is created with. */
const PEOPLE = {
    admin: { is_super_admin: true },
    hr: { is_hr: true },
    nobody: {},
    one: { has_retail_access: true },
    several: { has_finance_flow: true, has_purchasing_flow: true, has_sales_flow: true },
    target: {},
    pair: {},
    watcher: {},
    gone: { is_super_admin: true, is_hr: true, has_finance_flow: true, is_deleted: true },
    simulator: { is_role_simulator: true },
}

const email = (key) => `access-${key.toLowerCase()}@${FIXTURE_DOMAIN}`
const ids = {}
const clients = {}
const groups = {}

const employeeRow = (address, extra) => ({
    email: address,
    name: address.split("@")[0],
    department: "OPERATIONS",
    role: "TEST",
    employment_status: "Regular",
    has_task_flow: false,
    offset_hours_balance: 0,
    sil_hours_balance: 0,
    hidden_nav_keys: [],
    ...extra,
})

async function cleanUp() {
    const pattern = `access-%@${FIXTURE_DOMAIN}`
    const mine = `select id from public.employees where email like $1`
    await sql().query(`delete from public.system_audit_logs where author_id in (${mine})`, [pattern])
    await sql().query(`delete from public.access_log where employee_id in (${mine}) or actor_id in (${mine})`, [pattern])
    await sql().query(`delete from public.employees where email like $1`, [pattern])
    await sql().query(`delete from public.access_groups where name like 'Test: %'`)
    const svc = serviceClient()
    const { data } = await svc.auth.admin.listUsers({ page: 1, perPage: 500 })
    for (const u of data.users.filter((u) => u.email?.startsWith("access-") && u.email.endsWith(FIXTURE_DOMAIN))) {
        await svc.auth.admin.deleteUser(u.id)
    }
}

/** A group of one's own, as a Super Admin will make on screen (#1837). */
async function makeGroup(name, rights) {
    const { rows } = await sql().query(
        `insert into public.access_groups (name) values ($1) returning id`,
        [`Test: ${name}`],
    )
    for (const [right, level] of Object.entries(rights)) {
        await sql().query(
            `insert into public.access_group_rights (group_id, right_key, level) values ($1, $2, $3)`,
            [rows[0].id, right, level],
        )
    }
    return rows[0].id
}

beforeAll(async () => {
    await cleanUp()
    const svc = serviceClient()
    for (const [key, extra] of Object.entries(PEOPLE)) {
        const { data, error } = await svc.auth.admin.createUser({
            email: email(key), password: CAST_PASSWORD, email_confirm: true,
        })
        if (error) throw new Error(`Creating auth user ${key}: ${error.message}`)
        ids[key] = data.user.id
        const { error: empError } = await svc.from("employees").insert({ id: data.user.id, ...employeeRow(email(key), extra) })
        if (empError) throw new Error(`Seeding ${key}: ${empError.message}`)
        const client = createClient(API_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
        const signIn = await client.auth.signInWithPassword({ email: email(key), password: CAST_PASSWORD })
        if (signIn.error) throw new Error(`Signing in ${key}: ${signIn.error.message}`)
        clients[key] = client
    }
    const { data, error } = await clients.admin.from("access_groups").select("id, key").not("key", "is", null)
    if (error) throw new Error(error.message)
    for (const g of data) groups[g.key] = g.id
})

afterAll(cleanUp)

const rpc = async (who, name, args) => {
    const { data, error } = await clients[who].rpc(name, args)
    if (error) return { ok: false, code: error.code, message: error.message }
    return { ok: true, data }
}
const has = async (who, right, level = "full") => {
    const res = await rpc(who, "has_access", { p_right: right, p_level: level })
    if (!res.ok) throw new Error(res.message)
    return res.data
}
const add = (actor, who, group) => rpc(actor, "access_add_member", { p_employee: ids[who], p_group: group })
const remove = (actor, who, group) => rpc(actor, "access_remove_member", { p_employee: ids[who], p_group: group })
const change = (actor, who, adds, removes = []) =>
    rpc(actor, "access_change_person_groups", { p_employee: ids[who], p_add: adds, p_remove: removes })
const heldBy = async (who) =>
    (await sql().query(`select group_id from public.access_group_members where employee_id = $1`, [ids[who]]))
        .rows.map((r) => r.group_id)
/** Leaves the person in exactly `list`, as the difference from what they hold. */
async function setGroups(actor, who, list) {
    const held = await heldBy(who)
    return change(actor, who, list.filter((g) => !held.includes(g)), held.filter((g) => !list.includes(g)))
}

/** What the person holds in full, as the app reads it off somebody else's row (#1853). */
async function heldInFull(who) {
    const { data, error } = await clients.hr.from("employees").select("accessRights:full_access").eq("id", ids[who]).single()
    if (error) throw new Error(error.message)
    expect(Object.values(data.accessRights).every((level) => level === "full")).toBe(true)
    return Object.keys(data.accessRights).sort()
}

async function history(who) {
    const { data, error } = await clients.hr
        .from("access_log")
        .select("group_name, action, actor_id, created_at")
        .eq("employee_id", ids[who])
        .order("created_at")
    if (error) throw new Error(error.message)
    return data
}

describe("rights and starting groups", () => {
    it("has every right of the spec, and a starting group for each at Full access", async () => {
        const { data: rights } = await clients.admin.from("access_rights").select("key, has_view")
        expect(rights.map((r) => r.key).sort()).toEqual(RIGHTS)
        expect(rights.filter((r) => r.has_view).map((r) => r.key).sort()).toEqual(["finance", "purchasing", "sales"])

        const { data: starting } = await clients.admin
            .from("access_groups")
            .select("key, access_group_rights(right_key, level)")
            .not("key", "is", null)
        expect(starting.map((g) => g.key).sort()).toEqual(RIGHTS)
        for (const g of starting) expect(g.access_group_rights).toEqual([{ right_key: g.key, level: "full" }])
    })
})

describe("the one question", () => {
    it("answers for a person in no group, in one, and in several", async () => {
        expect(await rpc("nobody", "my_access")).toMatchObject({ data: {} })
        expect(await rpc("one", "my_access")).toMatchObject({ data: { retail: "full" } })
        expect(await rpc("several", "my_access")).toMatchObject({
            data: { finance: "full", purchasing: "full", sales: "full" },
        })
        expect(await has("nobody", "retail")).toBe(false)
        expect(await has("one", "retail")).toBe(true)
        expect(await has("several", "purchasing")).toBe(true)
        expect(await has("several", "logistics")).toBe(false)
    })

    it("counts Full access as including View only", async () => {
        expect(await has("several", "finance", "view")).toBe(true)
    })

    it("refuses an unknown right or level", async () => {
        expect(await rpc("admin", "has_access", { p_right: "payroll" })).toMatchObject({ ok: false, code: "22023" })
        expect(await rpc("nobody", "has_access", { p_right: "sales", p_level: "edit" })).toMatchObject({ ok: false, code: "22023" })
    })

    it("gives a deleted employee nothing", async () => {
        expect(await rpc("gone", "my_access")).toMatchObject({ data: {} })
        expect(await has("gone", "super_admin")).toBe(false)
        for (const helper of ["is_super_admin", "is_hr", "has_finance_access", "ipas_can_read", "can_manage_venues"]) {
            expect([helper, (await rpc("gone", helper)).data]).toEqual([helper, false])
        }
    })

    it("is not for a visitor who is not signed in", async () => {
        const { error } = await anonymousClient().rpc("has_access", { p_right: "sales" })
        expect(error.code).toBe("42501")
    })

    it("keeps each old helper answering as before", async () => {
        expect((await rpc("admin", "is_super_admin")).data).toBe(true)
        expect((await rpc("hr", "is_hr")).data).toBe(true)
        expect((await rpc("hr", "is_super_admin")).data).toBe(false)
        expect((await rpc("several", "has_purchasing_access")).data).toBe(true)
        expect((await rpc("several", "has_logistics_access")).data).toBe(false)
        expect((await rpc("one", "can_handle_retail_queue")).data).toBe(true)
    })
})

describe("View only", () => {
    let viewGroup

    beforeAll(async () => {
        viewGroup = await makeGroup("Finance view", { finance: "view", purchasing: "view" })
        expect(await add("hr", "watcher", viewGroup)).toMatchObject({ ok: true })
    })

    it("answers yes to View and no to Full", async () => {
        expect(await has("watcher", "finance", "view")).toBe(true)
        expect(await has("watcher", "finance")).toBe(false)
        expect(await rpc("watcher", "my_access")).toMatchObject({ data: { finance: "view", purchasing: "view" } })
    })

    it("is not Full access, and the old helpers say no", async () => {
        expect(await heldInFull("watcher")).toEqual([])
        for (const helper of ["has_finance_access", "has_purchasing_access", "ipas_can_read_bank_details"]) {
            expect([helper, (await rpc("watcher", helper)).data]).toEqual([helper, false])
        }
    })

    it("cannot be given for a right that has one level", async () => {
        await expect(makeGroup("Retail view", { retail: "view" })).rejects.toThrow(/one level/)
    })
})

describe("adding and removing a person", () => {
    it("gives the right, and takes it away again", async () => {
        expect(await add("hr", "target", groups.purchasing)).toMatchObject({ ok: true })
        expect(await heldInFull("target")).toEqual(["purchasing"])
        expect(await has("target", "purchasing")).toBe(true)

        expect(await remove("hr", "target", groups.purchasing)).toMatchObject({ ok: true })
        expect(await heldInFull("target")).toEqual([])
        expect(await has("target", "purchasing")).toBe(false)
    })

    it("keeps a right another group still gives", async () => {
        const second = await makeGroup("Retail and Logistics", { retail: "full", logistics: "full" })
        expect(await setGroups("hr", "pair", [groups.retail, second])).toMatchObject({ ok: true })
        expect(await heldInFull("pair")).toEqual(["logistics", "retail"])

        expect(await remove("hr", "pair", groups.retail)).toMatchObject({ ok: true })
        expect(await heldInFull("pair")).toEqual(["logistics", "retail"])

        expect(await remove("hr", "pair", second)).toMatchObject({ ok: true })
        expect(await heldInFull("pair")).toEqual([])
    })

    it("keeps a group somebody else gave in between", async () => {
        expect(await add("hr", "target", groups.retail)).toMatchObject({ ok: true })
        // The form was opened here; another person adds a group before it is saved.
        expect(await add("admin", "target", groups.logistics)).toMatchObject({ ok: true })
        expect(await change("hr", "target", [groups.sales], [groups.retail])).toMatchObject({ ok: true })
        expect(await heldInFull("target")).toEqual(["logistics", "sales"])
        expect(await change("hr", "target", [], [groups.logistics, groups.sales])).toMatchObject({ ok: true })
        expect(await heldInFull("target")).toEqual([])
    })

    it("follows when a group starts or stops giving a right", async () => {
        const own = await makeGroup("Changing", { retail: "full" })
        expect(await add("hr", "pair", own)).toMatchObject({ ok: true })
        await sql().query(`insert into public.access_group_rights values ($1, 'logistics', 'full')`, [own])
        expect(await heldInFull("pair")).toEqual(["logistics", "retail"])
        await sql().query(`delete from public.access_groups where id = $1`, [own])
        expect(await heldInFull("pair")).toEqual([])
    })
})

describe("who may change who is in a group", () => {
    it("lets HR give Purchasing, Finance and Logistics to others, not to themselves", async () => {
        for (const right of ["purchasing", "finance", "logistics"]) {
            expect([right, (await add("hr", "hr", groups[right])).code]).toEqual([right, "42501"])
            expect(await add("hr", "target", groups[right])).toMatchObject({ ok: true })
            expect(await remove("hr", "target", groups[right])).toMatchObject({ ok: true })
        }
        expect(await setGroups("hr", "hr", [groups.hr, groups.finance])).toMatchObject({ ok: false, code: "42501" })
        expect(await heldInFull("hr")).toEqual(["hr"])
    })

    it("changes nothing when one of the groups is refused", async () => {
        expect(await add("admin", "hr", groups.retail)).toMatchObject({ ok: true })
        const before = (await history("hr")).length
        expect(await change("hr", "hr", [groups.sales, groups.finance], [groups.retail])).toMatchObject({
            ok: false, code: "42501",
        })
        expect(await heldInFull("hr")).toEqual(["hr", "retail"])
        expect(await history("hr")).toHaveLength(before)
        expect(await remove("admin", "hr", groups.retail)).toMatchObject({ ok: true })
    })

    it("lets HR give themselves the other rights, and a Super Admin give themselves any", async () => {
        expect(await add("hr", "hr", groups.retail)).toMatchObject({ ok: true })
        expect(await remove("hr", "hr", groups.retail)).toMatchObject({ ok: true })
        expect(await add("admin", "admin", groups.finance)).toMatchObject({ ok: true })
        expect(await remove("admin", "admin", groups.finance)).toMatchObject({ ok: true })
    })

    it("lets only a Super Admin give or take Super Admin, leave management and Flow editor", async () => {
        const hidden = await makeGroup("Carries Super Admin", { retail: "full", super_admin: "full" })
        for (const group of [groups.super_admin, groups.leave_management, groups.flow_editor, hidden]) {
            expect(await add("hr", "target", group)).toMatchObject({ ok: false, code: "42501" })
            expect(await add("admin", "target", group)).toMatchObject({ ok: true })
            expect(await remove("hr", "target", group)).toMatchObject({ ok: false, code: "42501" })
            expect(await remove("admin", "target", group)).toMatchObject({ ok: true })
        }
        expect(await heldInFull("target")).toEqual([])
    })

    it("refuses anyone else", async () => {
        expect(await add("several", "target", groups.retail)).toMatchObject({ ok: false, code: "42501" })
        expect(await add("several", "several", groups.hr)).toMatchObject({ ok: false, code: "42501" })
        expect(await setGroups("several", "target", [])).toMatchObject({ ok: false, code: "42501" })
        expect(await add("gone", "target", groups.retail)).toMatchObject({ ok: false, code: "42501" })
        const { error } = await anonymousClient().rpc("access_add_member", { p_employee: ids.target, p_group: groups.retail })
        expect(error.code).toBe("42501")
    })

    it("takes no direct write to the tables, and shows them only to HR and Super Admins", async () => {
        const row = { group_id: groups.super_admin, employee_id: ids.admin }
        for (const who of ["admin", "hr"]) {
            const { error } = await clients[who].from("access_group_members").insert({ ...row, employee_id: ids.target })
            expect(error.code).toBe("42501")
        }
        expect((await clients.admin.from("access_group_members").delete().eq("employee_id", row.employee_id)).error.code).toBe("42501")
        for (const table of ["access_rights", "access_groups", "access_group_rights", "access_group_members", "access_log"]) {
            const { data, error } = await clients.several.from(table).select("*")
            expect([table, error, data]).toEqual([table, null, []])
        }
    })
})

describe("history", () => {
    it("records who added or removed whom, in which group, and when", async () => {
        const before = (await history("nobody")).length
        const started = Date.now()
        await add("hr", "nobody", groups.retail)
        await remove("admin", "nobody", groups.retail)

        const lines = (await history("nobody")).slice(before)
        expect(lines.map((l) => [l.group_name, l.action, l.actor_id])).toEqual([
            ["Retail", "added", ids.hr],
            ["Retail", "removed", ids.admin],
        ])
        expect(new Date(lines[0].created_at).getTime()).toBeGreaterThan(started - 60_000)

        const { data } = await clients.hr
            .from("system_audit_logs")
            .select("content, author_id")
            .eq("entity_type", "EMPLOYEE")
            .eq("entity_id", ids.nobody)
            .eq("author_id", ids.hr)
        expect(data.at(-1).content).toBe("access-hr added access-nobody to the Retail Access Group.")
    })

    it("records nothing for a change that changes nothing", async () => {
        const before = (await history("one")).length
        await add("hr", "one", groups.retail)
        await remove("hr", "one", groups.finance)
        await setGroups("hr", "one", [groups.retail])
        expect(await history("one")).toHaveLength(before)
    })
})
