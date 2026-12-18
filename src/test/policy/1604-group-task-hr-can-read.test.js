/**
 * HR verifies Group Tasks, so HR must be able to read one, with its members and
 * history, once it waits for HR (and after HR verified it), even when HR is not
 * its creator, evaluator or a member. While members are still working, HR does
 * not see it, as before.
 *
 * Seam A: every assertion goes through a real signed-in client; the service
 * role only seeds and reads back.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD } from "./support/cast.js"

const PEOPLE = {
    hr: { department: "HUMAN RESOURCES", is_hr: true },
    creator: { department: "OPERATIONS", is_head: true },
    worker: { department: "OPERATIONS" },
    outsider: { department: "SALES" },
}

const ids = {}
const clients = {}
const groupTasks = []

const emailOf = (key) => `gthr-${key.toLowerCase()}@${FIXTURE_DOMAIN}`

async function seed(key, extra) {
    const svc = serviceClient()
    const email = emailOf(key)
    const { data, error } = await svc.auth.admin.createUser({ email, password: CAST_PASSWORD, email_confirm: true })
    if (error) throw new Error(`Creating auth user ${email}: ${error.message}`)
    const { error: empError } = await svc.from("employees").insert({
        id: data.user.id,
        email,
        name: `Group HR ${key}`,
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

async function makeGroupTask(status) {
    const svc = serviceClient()
    const { data, error } = await svc
        .from("committee_tasks")
        .insert({ title: `gthr fixture ${status}`, created_by: ids.creator, status })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding a group task: ${error.message}`)
    groupTasks.push(data.id)
    const { error: memberError } = await svc
        .from("committee_task_members")
        .insert({ committee_task_id: data.id, employee_id: ids.worker, task_description: "gthr part", status: "DONE" })
    if (memberError) throw new Error(`Seeding a member: ${memberError.message}`)
    return data.id
}

const readAs = async (key, id) => {
    const { data, error } = await clients[key]
        .from("committee_tasks")
        .select("id, members:committee_task_members(id, employee_id)")
        .eq("id", id)
    if (error) throw new Error(`Reading as ${key}: ${error.message}`)
    return data
}

beforeAll(async () => {
    for (const [key, extra] of Object.entries(PEOPLE)) ids[key] = await seed(key, extra)
    for (const key of Object.keys(PEOPLE)) clients[key] = await signIn(key)
})

afterAll(async () => {
    const svc = serviceClient()
    const all = Object.values(ids)
    if (groupTasks.length) {
        const { data: forTasks } = await svc.from("approvals").select("id").in("record_id", groupTasks)
        const approvalIds = (forTasks ?? []).map((a) => a.id)
        if (approvalIds.length) {
            await svc.from("approval_answers").delete().in("approval_id", approvalIds)
            await svc.from("approvals").delete().in("id", approvalIds)
        }
        await svc.from("committee_task_logs").delete().in("committee_task_id", groupTasks)
        await svc.from("committee_task_activity").delete().in("task_id", groupTasks)
        await svc.from("committee_task_members").delete().in("committee_task_id", groupTasks)
        await svc.from("committee_tasks").delete().in("id", groupTasks)
    }
    const { data: opened } = await svc.from("approvals").select("id").in("opened_by", all)
    const openedIds = (opened ?? []).map((a) => a.id)
    if (openedIds.length) {
        await svc.from("approval_answers").delete().in("approval_id", openedIds)
        await svc.from("approvals").delete().in("id", openedIds)
    }
    await svc.from("notifications").delete().in("recipient_id", all)
    await svc.from("notifications").delete().in("sender_id", all)
    const { error } = await svc.from("employees").delete().in("id", all)
    if (error) throw new Error(`Removing fixture employees: ${error.message}`)
    for (const id of all) await svc.auth.admin.deleteUser(id)
})

describe("HR reading a Group Task at its step", () => {
    it("lets HR read a Group Task waiting for HR, with its members", async () => {
        const id = await makeGroupTask("HR_PENDING")

        const rows = await readAs("hr", id)
        expect(rows).toHaveLength(1)
        expect(rows[0].members.map((m) => m.employee_id)).toEqual([ids.worker])
    })

    it("lets HR read one HR has verified", async () => {
        const id = await makeGroupTask("HR_VERIFIED")

        expect(await readAs("hr", id)).toHaveLength(1)
    })

    it("lets HR read the history of a Group Task waiting for HR", async () => {
        const id = await makeGroupTask("HR_PENDING")
        const { error: logError } = await serviceClient()
            .from("committee_task_logs")
            .insert({ committee_task_id: id, action: "RATED", actor_id: ids.creator, details: {} })
        if (logError) throw new Error(`Seeding a history line: ${logError.message}`)

        const { data, error } = await clients.hr.from("committee_task_logs").select("id").eq("committee_task_id", id)
        expect(error).toBeNull()
        expect(data).toHaveLength(1)
    })

    it("keeps an active Group Task away from HR", async () => {
        const id = await makeGroupTask("ACTIVE")

        expect(await readAs("hr", id)).toHaveLength(0)
    })

    it("keeps a Group Task waiting for HR away from someone who is not HR", async () => {
        const id = await makeGroupTask("HR_PENDING")

        expect(await readAs("outsider", id)).toHaveLength(0)
    })
})
