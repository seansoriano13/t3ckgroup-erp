/**
 * #1837 (spec #1830, ADR 0064): a Super Admin makes, renames, changes and removes
 * Access Groups; nobody can leave the company with no Super Admin; every change
 * leaves a history line.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient, sql } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD, anonymousClient } from "./support/cast.js"

const PEOPLE = {
    admin: { is_super_admin: true },
    second: { is_super_admin: true },
    hr: { is_hr: true },
    nobody: {},
    target: {},
}

const email = (key) => `edit-groups-${key.toLowerCase()}@${FIXTURE_DOMAIN}`
const NAME = "Edit test: "
const ids = {}
const clients = {}
const groups = {}
/** Super Admins who were there before this file, parked so "the last one" is ours to test. */
let parked = []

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
    const pattern = `edit-groups-%@${FIXTURE_DOMAIN}%`
    const mine = `select id from public.employees where email like $1`
    await sql().query(`delete from public.access_groups where name ilike $1`, [`%${NAME}%`])
    await sql().query(`delete from public.system_audit_logs where author_id in (${mine})`, [pattern])
    await sql().query(`delete from public.access_log where employee_id in (${mine}) or actor_id in (${mine})`, [pattern])
    await sql().query(`delete from public.employees where email like $1`, [pattern])
    const svc = serviceClient()
    const { data } = await svc.auth.admin.listUsers({ page: 1, perPage: 500 })
    for (const u of data.users.filter((u) => u.email?.startsWith("edit-groups-"))) {
        await svc.auth.admin.deleteUser(u.id)
    }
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

const save = (client, groupId, name, rights = null, description = null) =>
    client.rpc("access_save_group", { p_group: groupId, p_name: name, p_description: description, p_rights: rights })

const make = async (name, rights = {}, client = clients.admin) => {
    const { data, error } = await save(client, null, `${NAME}${name}`, rights)
    if (error) throw new Error(error.message)
    return data
}

const remove = (client, groupId) => client.rpc("access_remove_group", { p_group: groupId })
const join = (client, who, groupId) => client.rpc("access_add_member", { p_employee: ids[who], p_group: groupId })
const leave = (client, who, groupId) => client.rpc("access_remove_member", { p_employee: ids[who], p_group: groupId })

const groupRow = async (id) => (await sql().query(`select * from public.access_groups where id = $1`, [id])).rows[0]
const rightsOf = async (id) =>
    Object.fromEntries(
        (await sql().query(`select right_key, level from public.access_group_rights where group_id = $1`, [id])).rows
            .map((r) => [r.right_key, r.level]),
    )
const personRow = async (who) => (await sql().query(`select * from public.employees where id = $1`, [ids[who]])).rows[0]
const logOf = async (groupId) =>
    (await sql().query(`select * from public.access_log where group_id = $1 order by created_at`, [groupId])).rows
const activityOf = async (groupId) =>
    (await sql().query(
        `select content, author_id from public.system_audit_logs where metadata->>'groupId' = $1 order by created_at`,
        [groupId],
    )).rows
const stampOf = async (who) =>
    (await sql().query(`select changed_at from public.access_stamps where employee_id = $1`, [ids[who]])).rows[0]
        ?.changed_at?.getTime()
const superAdmins = async () =>
    (await sql().query(
        `select distinct m.employee_id from public.access_group_members m
           join public.access_group_rights r on r.group_id = m.group_id
           join public.employees e on e.id = m.employee_id
          where r.right_key = 'super_admin' and e.is_deleted is not true`,
    )).rows.map((r) => r.employee_id).sort()

beforeAll(async () => {
    await cleanUp()
    parked = (await sql().query(
        `delete from public.access_group_members m using public.access_group_rights r
          where r.group_id = m.group_id and r.right_key = 'super_admin'
         returning m.group_id, m.employee_id`,
    )).rows
    for (const [key, extra] of Object.entries(PEOPLE)) {
        const { data, error } = await serviceClient().from("employees").insert(employeeRow(email(key), extra)).select("id").single()
        if (error) throw new Error(`Creating ${key}: ${error.message}`)
        ids[key] = data.id
        clients[key] = await signIn(email(key))
    }
    const { rows } = await sql().query(`select key, id from public.access_groups where key is not null`)
    for (const row of rows) groups[row.key] = row.id
}, 60_000)

afterAll(async () => {
    await cleanUp()
    for (const { group_id, employee_id } of parked) {
        await sql().query(
            `insert into public.access_group_members (group_id, employee_id) values ($1, $2) on conflict do nothing`,
            [group_id, employee_id],
        )
    }
})

describe("who may make, change and remove a group", () => {
    it.each(["hr", "nobody"])("is refused to %s", async (who) => {
        const made = await make(`refusal ${who}`, { retail: "full" })
        for (const attempt of [
            save(clients[who], null, `${NAME}mine`, { retail: "full" }),
            save(clients[who], made, `${NAME}renamed`, null),
            save(clients[who], made, `${NAME}refusal ${who}`, { finance: "full" }),
            remove(clients[who], made),
        ]) {
            expect((await attempt).error?.code).toBe("42501")
        }
        expect(await rightsOf(made)).toEqual({ retail: "full" })
    })

    it("is refused to someone not signed in", async () => {
        const made = await make("anonymous")
        expect((await save(anonymousClient(), null, `${NAME}x`)).error).toBeTruthy()
        expect((await remove(anonymousClient(), made)).error).toBeTruthy()
    })

    it("lets HR read what a group gives, and write none of the tables", async () => {
        const made = await make("readable", { finance: "view" })
        const { data } = await clients.hr.from("access_group_rights").select("right_key, level").eq("group_id", made)
        expect(data).toEqual([{ right_key: "finance", level: "view" }])
        for (const client of [clients.hr, clients.admin]) {
            expect((await client.from("access_groups").update({ name: `${NAME}direct` }).eq("id", made)).error?.code).toBe("42501")
            expect((await client.from("access_group_rights").insert({ group_id: made, right_key: "hr" })).error?.code).toBe("42501")
            expect((await client.from("access_groups").delete().eq("id", made)).error?.code).toBe("42501")
        }
    })

    it("keeps the helpers from everyone", async () => {
        const made = await make("helpers")
        for (const [fn, args] of [
            ["_access_rights_text", { p_group: made }],
            ["_access_group_log", { p_actor: ids.admin, p_group: made, p_name: "x", p_action: "group_made", p_detail: "x", p_sentence: "x" }],
            ["_access_lock_group", { p_group: made }],
            ["_access_assert_super_admin_left", {}],
        ]) {
            expect((await clients.admin.rpc(fn, args)).error?.code).toBe("42501")
        }
    })
})

describe("what a group is", () => {
    it("has a name, a description and rights at their levels", async () => {
        const { data, error } = await save(clients.admin, null, `  ${NAME}viewers  `, { finance: "view", retail: "full" }, "  Looks only.  ")
        expect(error).toBeNull()
        expect(await groupRow(data)).toMatchObject({ name: `${NAME}viewers`, description: "Looks only.", key: null })
        expect(await rightsOf(data)).toEqual({ finance: "view", retail: "full" })
    })

    it("takes rights only from the list, and levels only where there are two", async () => {
        const cases = [
            [{ payroll: "full" }, /Unknown right: payroll/],
            [{ finance: "some" }, /Unknown access level/],
            [{ retail: "view" }, /one level/],
        ]
        for (const [rights, message] of cases) {
            const { error } = await save(clients.admin, null, `${NAME}typed`, rights)
            expect(error?.message).toMatch(message)
        }
        const { rows } = await sql().query(`select 1 from public.access_groups where name = $1`, [`${NAME}typed`])
        expect(rows).toEqual([])
    })

    it("needs a name", async () => {
        expect((await save(clients.admin, null, "   ")).error?.message).toBe("Give the Access Group a name.")
    })

    it("cannot share a name, whatever the case or spaces", async () => {
        await make("Twin")
        const other = await make("other")
        const taken = `  ${NAME.toUpperCase()}tWIN `
        for (const attempt of [save(clients.admin, null, taken), save(clients.admin, other, taken)]) {
            const { error } = await attempt
            expect(error?.code).toBe("23505")
            expect(error.message).toMatch(/^There is already an Access Group called/)
        }
        await expect(
            sql().query(`insert into public.access_groups (name) values ($1)`, [`  ${NAME}TWIN`]),
        ).rejects.toThrow(/access_groups_name_key/)
    })

    it("saves all of it or none of it", async () => {
        const made = await make("whole", { retail: "full" })
        const { error } = await save(clients.admin, made, `${NAME}whole, renamed`, { finance: "full", retail: "view" })
        expect(error).toBeTruthy()
        expect((await groupRow(made)).name).toBe(`${NAME}whole`)
        expect(await rightsOf(made)).toEqual({ retail: "full" })
    })

    it("changes at once what everyone in it holds", async () => {
        const made = await make("live", { retail: "full" })
        expect((await join(clients.hr, "target", made)).error).toBeNull()
        expect((await personRow("target")).has_retail_access).toBe(true)

        const before = await stampOf("target")
        await save(clients.admin, made, `${NAME}live`, { finance: "view" })
        expect(await personRow("target")).toMatchObject({ has_retail_access: false, has_finance_flow: false })
        expect((await clients.target.rpc("my_access")).data).toEqual({ finance: "view" })
        expect(await stampOf("target")).toBeGreaterThan(before)

        await save(clients.admin, made, `${NAME}live`, { finance: "full" })
        expect((await personRow("target")).has_finance_flow).toBe(true)
        expect((await remove(clients.admin, made)).error).toBeNull()
    })
})

describe("removing a group", () => {
    it("takes each person out, with a line each, and ends what it gave", async () => {
        const made = await make("going", { logistics: "full" })
        await join(clients.admin, "target", made)
        await join(clients.admin, "nobody", made)
        const before = await stampOf("target")

        expect((await remove(clients.admin, made)).error).toBeNull()

        expect(await groupRow(made)).toBeUndefined()
        expect((await personRow("target")).has_logistics_flow).toBe(false)
        expect((await personRow("nobody")).has_logistics_flow).toBe(false)
        expect(await stampOf("target")).toBeGreaterThan(before)
        const log = await logOf(made)
        const removed = log.filter((l) => l.action === "removed")
        expect(removed.map((l) => l.employee_id).sort()).toEqual([ids.target, ids.nobody].sort())
        expect(removed.every((l) => l.actor_id === ids.admin && l.group_name === `${NAME}going`)).toBe(true)
        expect(log.at(-1)).toMatchObject({ action: "group_removed", detail: "Logistics", actor_id: ids.admin })
    })

    it("is refused for the Super Admin and HR groups, which keep their right", async () => {
        for (const key of ["super_admin", "hr"]) {
            const { name } = await groupRow(groups[key])
            expect((await remove(clients.admin, groups[key])).error?.message).toMatch(/cannot be removed/)
            for (const rights of [{}, { retail: "full" }]) {
                expect((await save(clients.admin, groups[key], name, rights)).error?.message).toMatch(/always gives/)
            }
            expect(await rightsOf(groups[key])).toEqual({ [key]: "full" })
        }
    })

    it("is allowed for another starting group, which an old switch then cannot fill in silence", async () => {
        const db = await sql().connect()
        try {
            await db.query("begin")
            await db.query(`delete from public.access_groups where key in ('retail', 'task_flow')`)
            // A new row asks for Task Flow by default: it is left off, not refused.
            const made = await db.query(
                `insert into public.employees (email, name, department, role) values ($1, 'x', 'OPERATIONS', 'TEST') returning id`,
                [email("late")],
            )
            const row = await db.query(`select has_task_flow from public.employees where id = $1`, [made.rows[0].id])
            expect(row.rows[0].has_task_flow).toBe(false)
            await expect(
                db.query(`update public.employees set has_retail_access = true where id = $1`, [made.rows[0].id]),
            ).rejects.toThrow(/starting Retail group was removed/)
        } finally {
            await db.query("rollback")
            db.release()
        }
    })

    it("also raises when a starting group no longer gives its own right", async () => {
        const db = await sql().connect()
        try {
            await db.query("begin")
            await db.query(`delete from public.access_group_rights where group_id = $1`, [groups.retail])
            await expect(
                db.query(`update public.employees set has_retail_access = true where id = $1`, [ids.nobody]),
            ).rejects.toThrow(/no longer gives Retail/)
        } finally {
            await db.query("rollback")
            db.release()
        }
    })

    it("does not let HR reach a right put into a starting group by creating someone with its switch", async () => {
        const { name } = await groupRow(groups.retail)
        await save(clients.admin, groups.retail, name, { retail: "full", flow_editor: "full" })
        try {
            const { error } = await clients.hr.from("employees").insert(employeeRow(email("sneak"), { has_retail_access: true }))
            expect(error?.message).toMatch(/Only a Super Admin/)
        } finally {
            await save(clients.admin, groups.retail, name, { retail: "full" })
        }
    })
})

describe("the last Super Admin", () => {
    const LAST = /Someone must stay a Super Admin/
    const only = async (who) => {
        await sql().query(`delete from public.access_group_members where group_id = $1`, [groups.super_admin])
        for (const key of [].concat(who)) {
            await sql().query(`insert into public.access_group_members (group_id, employee_id) values ($1, $2)`, [groups.super_admin, ids[key]])
        }
    }

    it("cannot be taken out, one way or another", async () => {
        await only("admin")
        expect((await leave(clients.admin, "admin", groups.super_admin)).error?.message).toMatch(LAST)
        const set = await clients.admin.rpc("access_change_person_groups", {
            p_employee: ids.admin, p_add: [], p_remove: [groups.super_admin],
        })
        expect(set.error?.message).toMatch(LAST)
        const gone = await clients.admin.from("employees").update({ is_deleted: true }).eq("id", ids.admin)
        expect(gone.error?.message).toMatch(LAST)
        expect(await superAdmins()).toEqual([ids.admin])
    })

    it("cannot be emptied out of a group a Super Admin made", async () => {
        const made = await make("second way in", { super_admin: "full" })
        await join(clients.admin, "admin", made)
        await sql().query(`delete from public.access_group_members where group_id = $1`, [groups.super_admin])

        expect((await remove(clients.admin, made)).error?.message).toMatch(LAST)
        expect((await save(clients.admin, made, `${NAME}second way in`, {})).error?.message).toMatch(LAST)
        expect((await leave(clients.admin, "admin", made)).error?.message).toMatch(LAST)
        expect(await superAdmins()).toEqual([ids.admin])
        expect(await rightsOf(made)).toEqual({ super_admin: "full" })

        await only("admin")
        expect((await remove(clients.admin, made)).error).toBeNull()
    })

    it("can go once someone else holds it, and a deleted person does not count", async () => {
        await only(["admin", "second"])
        await sql().query(`update public.employees set is_deleted = true where id = $1`, [ids.second])
        try {
            expect((await leave(clients.admin, "admin", groups.super_admin)).error?.message).toMatch(LAST)
        } finally {
            await sql().query(`update public.employees set is_deleted = false where id = $1`, [ids.second])
        }
        expect((await leave(clients.admin, "second", groups.super_admin)).error).toBeNull()
        await only("admin")
    })

    it("is kept when two remove each other at the same moment", async () => {
        await only(["admin", "second"])
        const as = async (who) => {
            const db = await sql().connect()
            await db.query("begin")
            await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ email: email(who), role: "authenticated" })])
            return db
        }
        const first = await as("admin")
        const second = await as("second")
        try {
            await first.query(`select public.access_remove_member($1, $2)`, [ids.second, groups.super_admin])
            const other = second.query(`select public.access_remove_member($1, $2)`, [ids.admin, groups.super_admin])
                .then(() => null, (error) => error)
            // Let the second reach its wait before the first commits.
            await new Promise((resolve) => setTimeout(resolve, 500))
            await first.query("commit")
            expect((await other)?.message).toMatch(LAST)
        } finally {
            await first.query("rollback")
            await second.query("rollback")
            first.release()
            second.release()
        }
        expect(await superAdmins()).toEqual([ids.admin])
    })
})

describe("history", () => {
    it("has a line for each change to a group, saying old and new, and none for no change", async () => {
        const made = await make("told", { retail: "full" })
        await save(clients.admin, made, `${NAME}told`, { retail: "full" })
        await save(clients.admin, made, `${NAME}retold`, { retail: "full", finance: "view" }, "For looking.")

        const log = await logOf(made)
        expect(log.map((l) => [l.action, l.detail])).toEqual([
            ["group_made", "Retail"],
            ["group_renamed", `${NAME}told → ${NAME}retold`],
            ["group_described", "none → For looking."],
            ["group_rights_changed", "Retail → Finance (View only), Retail"],
        ])
        expect(log.every((l) => l.actor_id === ids.admin && l.employee_id === null)).toBe(true)

        const activity = await activityOf(made)
        expect(activity).toHaveLength(4)
        expect(activity.every((a) => a.author_id === ids.admin)).toBe(true)
        expect(activity.map((a) => a.content).join("\n")).toContain(`renamed the ${NAME}told Access Group to ${NAME}retold.`)

        const { data } = await clients.hr.from("access_log").select("id").eq("group_id", made)
        expect(data).toHaveLength(4)
        const hidden = await clients.nobody.from("access_log").select("id").eq("group_id", made)
        expect(hidden.data).toEqual([])
    })
})
