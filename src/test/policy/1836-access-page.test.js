/**
 * #1836 (spec #1830, ADR 0064): what the Access page asks the database for.
 * Why a group is locked, a new employee saved with their groups or not at all,
 * the change signal, and who reads the history and the sign-off lists.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient, sql } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD, anonymousClient } from "./support/cast.js"

/** key -> the switches the person is created with. */
const PEOPLE = {
    admin: { is_super_admin: true },
    hr: { is_hr: true },
    nobody: {},
    target: {},
}

const email = (key) => `page-${key.toLowerCase()}@${FIXTURE_DOMAIN}`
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
    const pattern = `page-%@${FIXTURE_DOMAIN}`
    const mine = `select id from public.employees where email like $1`
    await sql().query(`delete from public.system_audit_logs where author_id in (${mine})`, [pattern])
    await sql().query(`delete from public.access_log where employee_id in (${mine}) or actor_id in (${mine})`, [pattern])
    await sql().query(`delete from public.ipas_signer_lists where employee_id in (${mine})`, [pattern])
    await sql().query(`delete from public.employees where email like $1`, [pattern])
    await sql().query(`delete from public.access_groups where name like 'Page test: %'`)
    const svc = serviceClient()
    const { data } = await svc.auth.admin.listUsers({ page: 1, perPage: 500 })
    for (const u of data.users.filter((u) => u.email?.startsWith("page-") && u.email.endsWith(FIXTURE_DOMAIN))) {
        await svc.auth.admin.deleteUser(u.id)
    }
}

/** A group of one's own, as a Super Admin will make on screen (#1837). */
async function makeGroup(name, rights) {
    const { rows } = await sql().query(`insert into public.access_groups (name) values ($1) returning id`, [`Page test: ${name}`])
    for (const [right, level] of Object.entries(rights)) {
        await sql().query(`insert into public.access_group_rights (group_id, right_key, level) values ($1, $2, $3)`, [rows[0].id, right, level])
    }
    return rows[0].id
}

async function signIn(address) {
    const svc = serviceClient()
    const { error } = await svc.auth.admin.createUser({ email: address, password: CAST_PASSWORD, email_confirm: true })
    if (error && !/already/i.test(error.message)) throw new Error(error.message)
    const client = createClient(API_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
    const signedIn = await client.auth.signInWithPassword({ email: address, password: CAST_PASSWORD })
    if (signedIn.error) throw new Error(signedIn.error.message)
    return client
}

const choices = async (client, employeeId) => {
    const { data, error } = await client.rpc("access_group_choices", { p_employee: employeeId })
    if (error) return { error }
    return Object.fromEntries(data.map((r) => [r.group_id, r.refusal]))
}

const heldBy = async (employeeId) => {
    const { rows } = await sql().query(`select group_id from public.access_group_members where employee_id = $1`, [employeeId])
    return rows.map((r) => r.group_id).sort()
}

const rowOf = async (address) => (await sql().query(`select * from public.employees where email = $1`, [address])).rows[0]

const stampOf = async (employeeId) =>
    (await sql().query(`select changed_at from public.access_stamps where employee_id = $1`, [employeeId])).rows[0]?.changed_at?.getTime()

const create = (client, address, groupIds, extra = {}) =>
    client.rpc("access_create_employee", {
        p_employee: { email: address, name: "New Person", department: "SALES", role: "TEST", ...extra },
        p_groups: groupIds,
    })

beforeAll(async () => {
    await cleanUp()
    for (const [key, extra] of Object.entries(PEOPLE)) {
        const { data, error } = await serviceClient().from("employees").insert(employeeRow(email(key), extra)).select("id").single()
        if (error) throw new Error(`Creating ${key}: ${error.message}`)
        ids[key] = data.id
        clients[key] = await signIn(email(key))
    }
    const { rows } = await sql().query(`select key, id from public.access_groups where key is not null`)
    for (const row of rows) groups[row.key] = row.id
}, 60_000)

afterAll(cleanUp)

describe("why a group is locked", () => {
    it("locks nothing for a Super Admin", async () => {
        const all = await choices(clients.admin, ids.admin)
        expect(Object.values(all).filter(Boolean)).toEqual([])
    })

    it("locks the Super Admin only groups for HR, custom ones too, with the reason", async () => {
        const custom = await makeGroup("flows", { retail: "full", flow_editor: "full" })
        const all = await choices(clients.hr, ids.target)
        for (const id of [groups.super_admin, groups.leave_management, groups.flow_editor, custom]) {
            expect(all[id]).toMatch(/Only a Super Admin/)
        }
        expect(all[groups.finance]).toBeNull()
        expect(all[groups.retail]).toBeNull()
    })

    it("locks HR's own Purchasing, Finance and Logistics, and not a new person's", async () => {
        const own = await choices(clients.hr, ids.hr)
        for (const key of ["purchasing", "finance", "logistics"]) {
            expect(own[groups[key]]).toMatch(/your own/)
        }
        const fresh = await choices(clients.hr, null)
        expect(fresh[groups.finance]).toBeNull()
    })

    it("is refused to anyone else", async () => {
        expect((await choices(clients.nobody, ids.target)).error?.code).toBe("42501")
        expect((await choices(anonymousClient(), ids.target)).error).toBeTruthy()
    })
})

describe("a new employee and their groups", () => {
    it("are saved together, custom groups too, and the switches follow", async () => {
        const custom = await makeGroup("retail and view", { retail: "full", finance: "view" })
        const address = email("made")
        const { data, error } = await create(clients.hr, address, [groups.sales, custom])
        expect(error).toBeNull()

        expect(await heldBy(data)).toEqual([groups.sales, custom].sort())
        const row = await rowOf(address)
        expect(row).toMatchObject({
            id: data,
            has_sales_flow: true,
            has_retail_access: true,
            has_finance_flow: false,
            // The column's default is on; only the picked groups count.
            has_task_flow: false,
        })
        const log = await sql().query(`select group_id, actor_id, action from public.access_log where employee_id = $1`, [data])
        expect(log.rows).toHaveLength(2)
        expect(log.rows.every((l) => l.actor_id === ids.hr && l.action === "added")).toBe(true)
    })

    it("are both refused when one group may not be given", async () => {
        const address = email("refused")
        const { error } = await create(clients.hr, address, [groups.sales, groups.super_admin])
        expect(error?.code).toBe("42501")
        expect(await rowOf(address)).toBeUndefined()
    })

    it("ignores what is not a column, as an older copy of the app sends the switches", async () => {
        const address = email("switches")
        const { error } = await create(clients.hr, address, [], { an_old_switch: true })
        expect(error).toBeNull()
        expect(await rowOf(address)).toMatchObject({ is_super_admin: false, has_finance_flow: false })
    })

    it("cannot be created by anyone else", async () => {
        const address = email("sneaky")
        const { error } = await create(clients.nobody, address, [])
        expect(error?.code).toBe("42501")
        expect(await rowOf(address)).toBeUndefined()
        expect((await create(anonymousClient(), address, [])).error).toBeTruthy()
    })

    it("keeps the other creating checks", async () => {
        const address = email("simulator")
        const { error } = await create(clients.hr, address, [], { is_role_simulator: true })
        expect(error?.code).toBe("42501")
        expect(await rowOf(address)).toBeUndefined()
    })
})

describe("the change signal", () => {
    it("moves when a person's groups change, and only its owner reads it", async () => {
        const before = await stampOf(ids.target)
        const { error } = await clients.hr.rpc("access_add_member", { p_employee: ids.target, p_group: groups.retail })
        expect(error).toBeNull()
        const added = await stampOf(ids.target)
        expect(added).toBeGreaterThan(before ?? 0)

        await clients.hr.rpc("access_remove_member", { p_employee: ids.target, p_group: groups.retail })
        expect(await stampOf(ids.target)).toBeGreaterThan(added)

        const own = await clients.target.from("access_stamps").select("employee_id")
        expect(own.data).toEqual([{ employee_id: ids.target }])
        const others = await clients.hr.from("access_stamps").select("employee_id").eq("employee_id", ids.target)
        expect(others.data).toEqual([])
        const write = await clients.target.from("access_stamps").update({ changed_at: new Date().toISOString() }).eq("employee_id", ids.target).select()
        expect(write.error?.code).toBe("42501")
    })

    it("moves for a View only change, which moves no switch", async () => {
        const custom = await makeGroup("looker", { retail: "full" })
        await clients.admin.rpc("access_add_member", { p_employee: ids.target, p_group: custom })
        const before = await stampOf(ids.target)
        await sql().query(`insert into public.access_group_rights (group_id, right_key, level) values ($1, 'sales', 'view')`, [custom])
        expect(await stampOf(ids.target)).toBeGreaterThan(before)
    })

    it("is in the realtime publication", async () => {
        const { rows } = await sql().query(
            `select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'access_stamps'`,
        )
        expect(rows).toHaveLength(1)
    })
})

describe("the history and the sign-off lists", () => {
    beforeAll(async () => {
        await sql().query(`insert into public.ipas_signer_lists (list_key, employee_id) values ('s1_approved', $1)`, [ids.target])
    })

    const onList = (client) => client.from("ipas_signer_lists").select("list_key").eq("employee_id", ids.target)

    it("HR reads who is on them, and cannot change them", async () => {
        expect((await onList(clients.hr)).data).toEqual([{ list_key: "s1_approved" }])

        const insert = await clients.hr.from("ipas_signer_lists").insert({ list_key: "s3_approved", employee_id: ids.target })
        expect(insert.error?.code).toBe("42501")
        // Refused either way (no delete grant, or no row for the policy); the row stays.
        await clients.hr.from("ipas_signer_lists").delete().eq("employee_id", ids.target)
        expect((await sql().query(`select 1 from public.ipas_signer_lists where employee_id = $1`, [ids.target])).rows).toHaveLength(1)
        const set = await clients.hr.rpc("ipas_set_signer_list", { p_list_key: "s1_approved", p_employee_ids: [] })
        expect(set.error?.code).toBe("42501")
        // Reading the lists opens nothing else of IPAS.
        expect((await clients.hr.rpc("ipas_can_read")).data).toBe(false)
    })

    it("someone else still reads none of them", async () => {
        expect((await onList(clients.nobody)).data).toEqual([])
    })

    it("only HR and Super Admins read the history of others", async () => {
        const read = (client) => client.from("access_log").select("id").eq("employee_id", ids.target)
        expect((await read(clients.hr)).data.length).toBeGreaterThan(0)
        expect((await read(clients.admin)).data.length).toBeGreaterThan(0)
        expect((await read(clients.nobody)).data).toEqual([])
    })
})
