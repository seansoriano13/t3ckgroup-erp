/**
 * A task names the head who grades it. When that head has since left, or is
 * no longer a head, the task must not wait on nobody: the author's department
 * heads can grade it, and it shows in their queue. While the named head can
 * still grade, the other heads stay out, as before.
 *
 * Seam A: every assertion goes through a real signed-in client; the service
 * role only seeds and reads back.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD } from "./support/cast.js"

const PEOPLE = {
    deptHead: { department: "OPERATIONS", is_head: true },
    namedHead: { department: "OPERATIONS", is_head: true },
    staff: { department: "OPERATIONS" },
    superAdmin: { department: "ADMINISTRATION", is_super_admin: true },
}

const ids = {}
const clients = {}
const tasks = []

const emailOf = (key) => `headleft-${key.toLowerCase()}@${FIXTURE_DOMAIN}`

async function seed(key, extra) {
    const svc = serviceClient()
    const email = emailOf(key)
    const { data, error } = await svc.auth.admin.createUser({ email, password: CAST_PASSWORD, email_confirm: true })
    if (error) throw new Error(`Creating auth user ${email}: ${error.message}`)
    const { error: empError } = await svc.from("employees").insert({
        id: data.user.id,
        email,
        name: `Head left ${key}`,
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

async function makeTask() {
    const { data, error } = await serviceClient()
        .from("tasks")
        .insert({
            logged_by: ids.staff,
            reported_to: ids.namedHead,
            task_description: "head-left fixture task",
            status: "AWAITING APPROVAL",
        })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding a task: ${error.message}`)
    tasks.push(data.id)
    return data.id
}

// Through a Super Admin: the role guard keeps a head flag that anyone else (the service role included) changes.
const setNamedHead = async (fields) => {
    const { data, error } = await clients.superAdmin.from("employees").update(fields).eq("id", ids.namedHead).select("is_head, is_deleted").single()
    if (error) throw new Error(`Updating the named head: ${error.message}`)
    expect(data).toMatchObject(fields)
}

const grade = (key, taskId) =>
    clients[key].rpc("approval_answer", {
        p_type: "task", p_record: taskId, p_step: "grade", p_answer: "approved", p_reason: null, p_detail: { grade: 4 },
    })

const waitingIds = async (key) => {
    const { data, error } = await clients[key].rpc("approval_waiting_for_me", { p_type: "task" })
    if (error) throw new Error(`Reading the queue: ${error.message}`)
    return JSON.stringify(data ?? [])
}

beforeAll(async () => {
    for (const [key, extra] of Object.entries(PEOPLE)) ids[key] = await seed(key, extra)
    for (const key of Object.keys(PEOPLE)) clients[key] = await signIn(key)
})

afterAll(async () => {
    const svc = serviceClient()
    const all = Object.values(ids)
    const { data: opened } = await svc.from("approvals").select("id").in("opened_by", all)
    const { data: forTasks } = await svc.from("approvals").select("id").in("record_id", tasks.length ? tasks : ["00000000-0000-0000-0000-000000000000"])
    const approvalIds = [...new Set([...(opened ?? []), ...(forTasks ?? [])].map((a) => a.id))]
    if (approvalIds.length) {
        await svc.from("approval_answers").delete().in("approval_id", approvalIds)
        await svc.from("approvals").delete().in("id", approvalIds)
    }
    await svc.from("notifications").delete().in("recipient_id", all)
    await svc.from("notifications").delete().in("sender_id", all)
    if (tasks.length) {
        await svc.from("task_activity").delete().in("task_id", tasks)
        await svc.from("tasks").delete().in("id", tasks)
    }
    const { error } = await svc.from("employees").delete().in("id", all)
    if (error) throw new Error(`Removing fixture employees: ${error.message}`)
    for (const id of all) await svc.auth.admin.deleteUser(id)
})

describe("a task whose named head can no longer grade", () => {
    it("keeps the other department heads out while the named head is still a head", async () => {
        await setNamedHead({ is_head: true, is_deleted: false })
        const taskId = await makeTask()

        const { error } = await grade("deptHead", taskId)
        expect(error?.code).toBe("42501")
        expect(await waitingIds("deptHead")).not.toContain(taskId)
    })

    it("lets the department's head grade it once the named head has left", async () => {
        await setNamedHead({ is_head: true, is_deleted: true })
        const taskId = await makeTask()

        expect(await waitingIds("deptHead")).toContain(taskId)
        const { error } = await grade("deptHead", taskId)
        expect(error).toBeNull()

        const { data } = await serviceClient().from("tasks").select("status, grade, evaluated_by").eq("id", taskId).single()
        expect(data).toMatchObject({ status: "COMPLETED", grade: 4, evaluated_by: ids.deptHead })
    })

    it("lets the department's head grade it once the named head is no longer a head", async () => {
        await setNamedHead({ is_head: false, is_deleted: false })
        const taskId = await makeTask()

        expect(await waitingIds("deptHead")).toContain(taskId)
        const { error } = await grade("deptHead", taskId)
        expect(error).toBeNull()
    })
})
