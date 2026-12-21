/**
 * Permission holes closed in one pass (data-checks run 4, batch 8):
 *
 *  1. HR may still edit employees, but only a Super Admin may give someone
 *     Role Simulator access, or change a Super Admin's email. Either one was a
 *     path for HR to make themselves a Super Admin.
 *  2. canvass_fill_from_winner is only for the trigger that calls it; signed-in
 *     users cannot run it straight from the browser.
 *  3. A head can manage another employee's task only when that employee is in
 *     the head's own department, or the task is reported to the head.
 *  4. An employee cannot withdraw an approved leave that has already been
 *     taken by editing the row directly (the withdraw buttons already refused).
 *
 * Seam A: every assertion goes through a real signed-in client; the service
 * role only seeds and reads back.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD } from "./support/cast.js"
import { tryUpdate, tryInsert, RLS_VIOLATION } from "./support/access.js"

const PEOPLE = {
    hr: { department: "HUMAN RESOURCES", is_hr: true },
    superAdmin: { department: "ADMINISTRATION", is_super_admin: true },
    salesHead: { department: "SALES", is_head: true },
    opsHead: { department: "OPERATIONS", is_head: true },
    opsStaff: { department: "OPERATIONS" },
}

const ids = {}
const clients = {}
const tasks = []
const leaves = []

const emailOf = (key) => `holes-${key.toLowerCase()}@${FIXTURE_DOMAIN}`

async function seed(key, extra) {
    const svc = serviceClient()
    const email = emailOf(key)
    const { data, error } = await svc.auth.admin.createUser({ email, password: CAST_PASSWORD, email_confirm: true })
    if (error) throw new Error(`Creating auth user ${email}: ${error.message}`)
    const { error: empError } = await svc.from("employees").insert({
        id: data.user.id,
        email,
        name: `Holes ${key}`,
        sub_department: null,
        role: "TEST",
        employment_status: "Regular",
        offset_hours_balance: 0,
        sil_hours_balance: 0,
        hidden_nav_keys: [],
        ...extra,
    })
    if (empError) throw new Error(`Seeding employee ${email}: ${empError.message}`)
    return data.user.id
}

async function signIn(key) {
    const client = createClient(API_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
    const { error } = await client.auth.signInWithPassword({ email: emailOf(key), password: CAST_PASSWORD })
    if (error) throw new Error(`Signing in as ${key}: ${error.message}`)
    return client
}

async function employee(id) {
    const { data, error } = await serviceClient().from("employees").select("*").eq("id", id).single()
    if (error) throw new Error(`Reading employee: ${error.message}`)
    return data
}

async function makeTask(loggedBy, reportedTo = null) {
    const { data, error } = await serviceClient()
        .from("tasks")
        .insert({ logged_by: loggedBy, reported_to: reportedTo, task_description: "holes fixture task" })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding a task: ${error.message}`)
    tasks.push(data.id)
    return data.id
}

function manilaDate(offsetDays) {
    const now = new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000)
    return now.toISOString().slice(0, 10)
}

async function makeApprovedLwop(date) {
    const { data, error } = await serviceClient()
        .from("lwop_leaves")
        .insert({ employee_id: ids.opsStaff, date, hours: 8, reason: "holes fixture", status: "APPROVED" })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding an LWOP: ${error.message}`)
    leaves.push(data.id)
    return data.id
}

beforeAll(async () => {
    for (const [key, extra] of Object.entries(PEOPLE)) ids[key] = await seed(key, extra)
    for (const key of Object.keys(PEOPLE)) clients[key] = await signIn(key)
})

afterAll(async () => {
    const svc = serviceClient()
    const all = Object.values(ids)
    // A new task or leave opens an approval in its owner's name.
    const { data: opened } = await svc.from("approvals").select("id").in("opened_by", all)
    const approvalIds = (opened ?? []).map((a) => a.id)
    if (approvalIds.length) {
        await svc.from("approval_answers").delete().in("approval_id", approvalIds)
        await svc.from("approvals").delete().in("id", approvalIds)
    }
    await svc.from("notifications").delete().in("recipient_id", all)
    await svc.from("notifications").delete().in("sender_id", all)
    if (leaves.length) await svc.from("lwop_leaves").delete().in("id", leaves)
    if (tasks.length) await svc.from("tasks").delete().in("id", tasks)
    const { error } = await svc.from("employees").delete().in("id", all)
    if (error) throw new Error(`Removing the fixture employees: ${error.message}`)
    for (const id of all) await svc.auth.admin.deleteUser(id)
})

describe("Role Simulator access and Super Admin emails", () => {
    it("refuses HR giving an employee Role Simulator access", async () => {
        const result = await tryUpdate(clients.hr, "employees", ids.opsStaff, { is_role_simulator: true })
        expect(result.ok, "HR was allowed").toBe(false)
        expect(result.code).toBe(RLS_VIOLATION)
        expect((await employee(ids.opsStaff)).is_role_simulator).toBe(false)
    })

    it("refuses HR giving themselves Role Simulator access", async () => {
        const result = await tryUpdate(clients.hr, "employees", ids.hr, { is_role_simulator: true })
        expect(result.ok).toBe(false)
        expect((await employee(ids.hr)).is_role_simulator).toBe(false)
    })

    it("refuses HR changing a Super Admin's email", async () => {
        const before = (await employee(ids.superAdmin)).email
        const result = await tryUpdate(clients.hr, "employees", ids.superAdmin, {
            email: `holes-taken-over@${FIXTURE_DOMAIN}`,
        })
        expect(result.ok, "HR was allowed").toBe(false)
        expect((await employee(ids.superAdmin)).email).toBe(before)
    })

    it("still lets HR edit an ordinary employee's details", async () => {
        const result = await tryUpdate(clients.hr, "employees", ids.opsStaff, { role: "HOLES EDITED" })
        expect(result.affected, result.message).toBe(1)
    })

    it("still lets a Super Admin give and take back Role Simulator access", async () => {
        const on = await tryUpdate(clients.superAdmin, "employees", ids.opsStaff, { is_role_simulator: true })
        expect(on.affected, on.message).toBe(1)
        const off = await tryUpdate(clients.superAdmin, "employees", ids.opsStaff, { is_role_simulator: false })
        expect(off.affected, off.message).toBe(1)
    })
})

describe("canvass_fill_from_winner", () => {
    it("cannot be run by a signed-in user", async () => {
        const { error } = await clients.hr.rpc("canvass_fill_from_winner", {
            p_item_id: "00000000-0000-0000-0000-000000000000",
            p_supplier_id: "00000000-0000-0000-0000-000000000000",
        })
        expect(error, "the call went through").not.toBeNull()
        expect(error.message).toMatch(/permission denied/)
    })
})

describe("heads and other departments' tasks", () => {
    it("refuses a head from another department editing a task", async () => {
        const task = await makeTask(ids.opsStaff)
        const result = await tryUpdate(clients.salesHead, "tasks", task, { task_description: "edited across departments" })
        expect(result.affected, "the Sales head edited an Operations task").toBe(0)
    })

    it("lets the employee's own department head edit it", async () => {
        const task = await makeTask(ids.opsStaff)
        const result = await tryUpdate(clients.opsHead, "tasks", task, { task_description: "edited by own head" })
        expect(result.affected, result.message).toBe(1)
    })

    it("lets a head from another department edit a task reported to them", async () => {
        const task = await makeTask(ids.opsStaff, ids.salesHead)
        const result = await tryUpdate(clients.salesHead, "tasks", task, { task_description: "edited by reported-to" })
        expect(result.affected, result.message).toBe(1)
    })

    it("refuses a head from another department logging a task in an employee's name", async () => {
        const result = await tryInsert(clients.salesHead, "tasks", {
            logged_by: ids.opsStaff,
            task_description: "logged across departments",
        })
        if (result.ok) tasks.push(result.id)
        expect(result.ok, "the Sales head logged it").toBe(false)
    })

    it("lets the employee's own department head log a task in their name", async () => {
        const result = await tryInsert(clients.opsHead, "tasks", {
            logged_by: ids.opsStaff,
            task_description: "logged by own head",
        })
        if (result.ok) tasks.push(result.id)
        expect(result.ok, result.message).toBe(true)
    })
})

describe("withdrawing an approved leave that was already taken", () => {
    it("refuses the employee cancelling a past approved LWOP directly", async () => {
        const leave = await makeApprovedLwop(manilaDate(-10))
        const result = await tryUpdate(clients.opsStaff, "lwop_leaves", leave, { status: "CANCELLED" })
        expect(result.ok, "the past leave was cancelled").toBe(false)
        expect(result.message).toMatch(/already been taken/)
    })

    it("still lets the employee withdraw an approved LWOP that has not started", async () => {
        const leave = await makeApprovedLwop(manilaDate(10))
        const result = await tryUpdate(clients.opsStaff, "lwop_leaves", leave, { status: "CANCELLED" })
        expect(result.affected, result.message).toBe(1)
    })

    it("still lets HR cancel a past approved LWOP", async () => {
        const leave = await makeApprovedLwop(manilaDate(-12))
        const result = await tryUpdate(clients.hr, "lwop_leaves", leave, { status: "CANCELLED" })
        expect(result.affected, result.message).toBe(1)
    })
})
