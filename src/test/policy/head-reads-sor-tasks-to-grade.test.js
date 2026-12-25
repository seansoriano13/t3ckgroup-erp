/**
 * A head reads a task on an SOR they cannot open while it waits for their grade.
 *
 * The engine asked the department's head to grade such a task, but the tasks read
 * rule hid it (ADR 0021), so All approvals listed more tasks than Task Approvals
 * and the Dashboard, and the head graded without being able to read it.
 *
 * Seam A: every assertion goes through a real signed-in client; the service
 * role only seeds.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { createClient } from "@supabase/supabase-js"
import { API_URL, ANON_KEY, serviceClient } from "./support/stack.js"
import { FIXTURE_DOMAIN, CAST_PASSWORD } from "./support/cast.js"
import { MARKER, makeSor } from "./support/rows.js"
import { canRead } from "./support/access.js"

const PEOPLE = {
    registrar: { department: "SALES" },
    staff: { department: "OPERATIONS" },
    colleague: { department: "OPERATIONS" },
    deptHead: { department: "OPERATIONS", is_head: true },
    namedHead: { department: "OPERATIONS", is_head: true },
    otherHead: { department: "ACCOUNTING", is_head: true },
}

const ids = {}
const clients = {}
const tasks = []
let sorId

const emailOf = (key) => `headreads-${key.toLowerCase()}@${FIXTURE_DOMAIN}`

async function seed(key, extra) {
    const svc = serviceClient()
    const email = emailOf(key)
    const { data, error } = await svc.auth.admin.createUser({ email, password: CAST_PASSWORD, email_confirm: true })
    if (error) throw new Error(`Creating auth user ${email}: ${error.message}`)
    const { error: empError } = await svc.from("employees").insert({
        id: data.user.id,
        email,
        name: `Head reads ${key}`,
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

async function makeSorTask(fields = {}) {
    const { data, error } = await serviceClient()
        .from("tasks")
        .insert({
            logged_by: ids.staff,
            opportunity_id: sorId,
            task_description: `${MARKER} head-reads fixture task`,
            status: "AWAITING APPROVAL",
            ...fields,
        })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding a task: ${error.message}`)
    tasks.push(data.id)
    return data.id
}

const waitingIds = async (key) => {
    const { data, error } = await clients[key].rpc("approval_waiting_for_me", { p_type: "task" })
    if (error) throw new Error(`Reading the queue: ${error.message}`)
    return (data ?? []).map((row) => row.record_id)
}

beforeAll(async () => {
    for (const [key, extra] of Object.entries(PEOPLE)) ids[key] = await seed(key, extra)
    for (const key of Object.keys(PEOPLE)) clients[key] = await signIn(key)
    sorId = await makeSor({ registeredBy: ids.registrar })
})

afterAll(async () => {
    const svc = serviceClient()
    const all = Object.values(ids)
    if (tasks.length) {
        const { data } = await svc.from("approvals").select("id").in("record_id", tasks)
        const approvalIds = (data ?? []).map((a) => a.id)
        if (approvalIds.length) {
            await svc.from("approval_answers").delete().in("approval_id", approvalIds)
            await svc.from("approvals").delete().in("id", approvalIds)
        }
    }
    await svc.from("notifications").delete().in("recipient_id", all)
    await svc.from("notifications").delete().in("sender_id", all)
    if (tasks.length) {
        await svc.from("task_activity").delete().in("task_id", tasks)
        await svc.from("tasks").delete().in("id", tasks)
    }
    if (sorId) await svc.from("sales_opportunities").delete().eq("id", sorId)
    const { error } = await svc.from("employees").delete().in("id", all)
    if (error) throw new Error(`Removing fixture employees: ${error.message}`)
    for (const id of all) await svc.auth.admin.deleteUser(id)
})

describe("a head and the tasks on an SOR they cannot open", () => {
    it("lets the head who is asked to grade it read the task, and keeps the SOR closed", async () => {
        const taskId = await makeSorTask()

        expect(await waitingIds("deptHead")).toContain(taskId)
        expect(await canRead(clients.deptHead, "tasks", taskId)).toBe(true)
        expect(await canRead(clients.deptHead, "sales_opportunities", sorId)).toBe(false)
    })

    it("closes the task again once it is graded", async () => {
        const taskId = await makeSorTask()
        const { error } = await clients.deptHead.rpc("approval_answer", {
            p_type: "task", p_record: taskId, p_step: "grade", p_answer: "approved", p_reason: null, p_detail: { grade: 4 },
        })
        expect(error).toBeNull()

        expect(await waitingIds("deptHead")).not.toContain(taskId)
        expect(await canRead(clients.deptHead, "tasks", taskId)).toBe(false)
    })

    it("stays closed to a head who is not asked: another department's, or when the task names a different head", async () => {
        const open = await makeSorTask()
        expect(await canRead(clients.otherHead, "tasks", open)).toBe(false)

        const named = await makeSorTask({ reported_to: ids.namedHead })
        expect(await canRead(clients.namedHead, "tasks", named)).toBe(true)
        expect(await canRead(clients.deptHead, "tasks", named)).toBe(false)
    })

    it("stays closed to a colleague of the person who logged it", async () => {
        const taskId = await makeSorTask()
        expect(await canRead(clients.colleague, "tasks", taskId)).toBe(false)
    })
})
