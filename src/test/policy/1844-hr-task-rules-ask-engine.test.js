/**
 * Task, Group Task, time off, Activity and HR rules ask the access engine (#1844,
 * spec #1830). The catalogue scan keeps them from reading an old switch again;
 * the reach checks hold for the schema before the change as well as after it, so
 * a head manages the same people.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql, closeSql } from "./support/stack.js"
import { MARKER, makeTask } from "./support/rows.js"

const FUNCTIONS = [
    "_approval_group_task_apply",
    "_approval_group_task_can_rate",
    "_approval_group_task_can_read",
    "_approval_group_task_person_on_step",
    "_approval_group_task_step_people",
    "_approval_person_on_step",
    "_approval_task_can_read",
    "_approval_task_grade_people",
    "_approval_task_person_on_step",
    "_approval_task_verify_people",
    "_approval_time_off_staff",
    "_approval_activity_staff",
    "_approval_timeoff_row_person_on_step",
    "activity_is_approver",
    "calendar_record_entries",
    "can_manage_activity_settings",
    "can_manage_group_tasks",
    "can_manage_venues",
    "cancel_meeting_request",
    "convert_task_to_group_task",
    "group_task_template_can_edit",
    "hr_attachment_writable",
    "printed_signature_readable",
    "protect_task_verification",
    "set_activity_status",
    "set_activity_status_word_hidden",
    "time_off_signature_paths_guard",
    "time_off_taken_cancel_guard",
]

const TABLES = [
    "tasks",
    "task_activity",
    "committee_tasks",
    "committee_task_logs",
    "group_task_templates",
    "sil_leaves",
    "offset_leaves",
    "lwop_leaves",
    "overtime_requests",
    "undertime_requests",
    "hr_day_shift_config",
    "hr_leave_categories",
    "companies",
]

const SWITCHES = [
    "is_hr",
    "is_super_admin",
    "can_manage_leaves",
    "can_edit_sales_flows",
    "has_task_flow",
    "has_sales_flow",
    "has_retail_access",
    "has_bug_report_access",
    "has_purchasing_flow",
    "has_finance_flow",
    "has_logistics_flow",
]

// A switch named as a column: not a function call, not the "AS name" Postgres
// puts on (select helper()), not a comment or a message.
function switchesRead(body) {
    const code = body
        .replace(/--[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/raise\s+(exception|notice|warning)\s+'(?:''|[^'])*'/gi, "")
        .replace(new RegExp(`\\bAS\\s+(${SWITCHES.join("|")})\\b`, "gi"), "")
    return SWITCHES.filter((name) => new RegExp(`\\b${name}\\b(?!\\s*\\()`).test(code))
}

const svc = () => serviceClient()
const made = { tasks: [], sil: [], templates: [], groupTasks: [] }
let salesTask
let opsTask

async function sil(employeeId, headId) {
    const { data, error } = await svc()
        .from("sil_leaves")
        .insert({ employee_id: employeeId, head_id: headId, date: "2027-03-01", hours: 8, reason: `${MARKER} 1844` })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding leave: ${error.message}`)
    made.sil.push(data.id)
    return data.id
}

beforeAll(async () => {
    await ensureCastLoaded()
    salesTask = await makeTask({ loggedBy: ids.ordinary })
    opsTask = await makeTask({ loggedBy: ids.outsider })
    made.tasks.push(salesTask, opsTask)
})

afterAll(async () => {
    if (made.groupTasks.length) await svc().from("committee_tasks").delete().in("id", made.groupTasks)
    if (made.tasks.length) await svc().from("tasks").delete().in("id", made.tasks)
    if (made.sil.length) await svc().from("sil_leaves").delete().in("id", made.sil)
    if (made.templates.length) await svc().from("group_task_templates").delete().in("id", made.templates)
    await closeSql()
})

describe("no old switch is read in these modules (#1844)", () => {
    it("by any of their functions", async () => {
        const { rows } = await sql().query(
            `select proname, prosrc from pg_proc
              where pronamespace = 'public'::regnamespace and proname = any($1)`,
            [FUNCTIONS],
        )
        expect(rows.map((r) => r.proname).sort()).toEqual([...FUNCTIONS].sort())
        const reading = rows.flatMap((r) => switchesRead(r.prosrc).map((s) => `${r.proname}: ${s}`))
        expect(reading).toEqual([])
    })

    it("by any of their table rules", async () => {
        const { rows } = await sql().query(
            `select tablename, policyname, coalesce(qual, '') || ' ' || coalesce(with_check, '') as body
               from pg_policies
              where (schemaname = 'public' and tablename = any($1))
                 or (schemaname = 'storage' and policyname = 'signatures_select_own_or_hr')`,
            [TABLES],
        )
        expect(rows.length).toBeGreaterThan(TABLES.length)
        const reading = rows.flatMap((r) =>
            switchesRead(r.body).map((s) => `${r.tablename} "${r.policyname}": ${s}`),
        )
        expect(reading).toEqual([])
    })
})

describe("a department head reaches the same people (#1844)", () => {
    it("converts a task of their own department, not another's", async () => {
        const head = await clientFor("head")
        const other = await head.rpc("convert_task_to_group_task", { p_task_id: opsTask })
        expect(other.error?.message).toMatch(/only convert tasks you own/)

        const own = await head.rpc("convert_task_to_group_task", { p_task_id: salesTask })
        expect(own.error).toBeNull()
        made.groupTasks.push(own.data)
    })

    it("grades their own people's tasks only", async () => {
        const task = await makeTask({ loggedBy: ids.ordinary })
        const elsewhere = await makeTask({ loggedBy: ids.outsider })
        made.tasks.push(task, elsewhere)
        const people = async (id) =>
            (await sql().query("select public._approval_task_grade_people($1) as id", [id])).rows.map((r) => r.id)
        expect((await people(task)).sort()).toEqual([ids.head, ids.subHead].sort())
        expect(await people(elsewhere)).toEqual([])
    })

    it("reads time off that names them, and no other", async () => {
        const named = await sil(ids.ordinary, ids.head)
        const notNamed = await sil(ids.outsider, ids.subHead)
        const head = await clientFor("head")
        const { data, error } = await head.from("sil_leaves").select("id").in("id", [named, notNamed])
        expect(error).toBeNull()
        expect(data.map((r) => r.id)).toEqual([named])
    })

    it("edits anyone's Group Task template, which an ordinary employee cannot", async () => {
        const { data: template, error } = await svc()
            .from("group_task_templates")
            .insert({ name: `${MARKER} 1844`, created_by: ids.outsider })
            .select("id")
            .single()
        if (error) throw new Error(`Seeding a template: ${error.message}`)
        made.templates.push(template.id)

        const rename = async (who) =>
            (await clientFor(who))
                .from("group_task_templates")
                .update({ title: who })
                .eq("id", template.id)
                .select("id")
        expect((await rename("ordinary")).data).toEqual([])
        expect((await rename("subHead")).data).toHaveLength(1)
    })
})

describe("HR and Super Admin records (#1844)", () => {
    const touch = async (who, table, key) => {
        const client = await clientFor(who)
        const { data: row } = await client.from(table).select("*").limit(1).single()
        const { data, error } = await client.from(table).update({ [key]: row[key] }).eq(key, row[key]).select(key)
        expect(error).toBeNull()
        return data.length > 0
    }

    it.each([
        ["hr_leave_categories", "label", { hr: true, superAdmin: true, leaveManager: false, head: false }],
        ["hr_day_shift_config", "weekday", { superAdmin: true, hr: false, head: false }],
    ])("%s is changed by the same people", async (table, key, expected) => {
        for (const [who, allowed] of Object.entries(expected)) {
            expect([who, await touch(who, table, key)]).toEqual([who, allowed])
        }
    })

    it("companies are added by HR, not by a head", async () => {
        const name = `${MARKER} 1844 company`
        const refused = await (await clientFor("head")).from("companies").insert({ name, sort_order: 999 })
        expect(refused.error?.code).toBe("42501")
        const { error } = await (await clientFor("hr")).from("companies").insert({ name, sort_order: 999 })
        expect(error).toBeNull()
        await svc().from("companies").delete().eq("name", name)
    })
})
