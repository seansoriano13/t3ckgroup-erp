/**
 * #1607 (spec #1596): References on Group Tasks made by hand, against real Postgres.
 *
 * The cast:
 *   ordinary     creates the hand-made task, and is not a Group Task manager -> "the creator"
 *   head         is a Group Task manager, made a member of the task below     -> "a manager"
 *   hr           is a Group Task manager who cannot see the task             -> refused (#1665)
 *   outsider     a member of the task                                         -> "a member"
 *   dealOwner    creates the task an SOR stage made                           -> "stage-created"
 *   support      on nothing                                                   -> cannot read the task
 *
 * A Reference is written only by add_group_task_reference / remove_group_task_reference. The table has
 * no write grant. group_task_reference_presence tells a deleted record from one the caller cannot read,
 * and returns nothing else about it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor, makeGroupTask } from "./support/rows.js"
import { RLS_VIOLATION } from "./support/access.js"

const svc = () => serviceClient()
const taskIds = []
const requestIds = []
let handTask
let stageTask
let sorId
let requestId
let stageSorId
let stageActionId
let stageId
let flowId
let saleTypeId
let visitId

const add = async (who, taskId, kind, recordId) =>
    (await clientFor(who)).rpc("add_group_task_reference", { p_task_id: taskId, p_kind: kind, p_record_id: recordId })
const remove = async (who, referenceId) =>
    (await clientFor(who)).rpc("remove_group_task_reference", { p_reference_id: referenceId })
const rowsFor = async (taskId) =>
    (await svc().from("committee_task_references").select("id, kind, record_id, added_by").eq("committee_task_id", taskId)).data

beforeAll(async () => {
    await ensureCastLoaded()

    // The creator is not a manager; the member is on the task; the manager is neither.
    handTask = (await makeGroupTask({ createdBy: ids.ordinary, memberId: ids.outsider })).taskId
    taskIds.push(handTask)

    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })

    await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    const made = await (await clientFor("outsider")).rpc("purchase_request_open", {
        p_title: `${MARKER} Reference target`,
        p_items: [{ name: `${MARKER} line`, quantity: 1, unit: "pc" }],
    })
    if (made.error) throw new Error(`purchase_request_open: ${made.error.message}`)
    requestId = made.data
    requestIds.push(requestId)

    // A Group Task an SOR stage created.
    const st = await svc().from("sale_types").insert({ name: `${MARKER} 1607` }).select("id").single()
    saleTypeId = st.data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    stageId = (await svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} S`, sort_order: 10 }).select("id").single()).data.id
    stageActionId = (await svc().from("flow_stage_actions").insert({ stage_id: stageId, kind: "create_individual_task" }).select("id").single()).data.id
    stageSorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    visitId = (await svc().from("sor_stage_visits").select("id").eq("opportunity_id", stageSorId).limit(1).single()).data.id
    const stage = await svc()
        .from("committee_tasks")
        .insert({
            title: `${MARKER} Stage made`,
            created_by: ids.dealOwner,
            status: "ACTIVE",
            opportunity_id: stageSorId,
            stage_action_id: stageActionId,
            stage_visit_id: visitId,
        })
        .select("id")
        .single()
    if (stage.error) throw new Error(`Seeding the stage task: ${stage.error.message}`)
    stageTask = stage.data.id
    taskIds.push(stageTask)
})

afterAll(async () => {
    for (const id of taskIds) {
        await svc().from("committee_task_references").delete().eq("committee_task_id", id)
        await svc().from("committee_task_logs").delete().eq("committee_task_id", id)
        await svc().from("committee_task_activity").delete().eq("task_id", id)
        await svc().from("committee_task_members").delete().eq("committee_task_id", id)
        await svc().from("committee_tasks").delete().eq("id", id)
    }
    for (const id of requestIds) {
        await svc().from("purchase_request_items").delete().eq("request_id", id)
        await svc().from("purchase_request_messages").delete().eq("request_id", id)
        await svc().from("purchase_request_members").delete().eq("request_id", id)
        await svc().from("purchase_requests").delete().eq("id", id)
    }
    await svc().from("sales_opportunities").delete().in("id", [sorId, stageSorId].filter(Boolean))
    await svc().from("flow_stage_actions").delete().eq("id", stageActionId)
    await svc().from("flow_stages").delete().eq("id", stageId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("adding a Reference", () => {
    it("lets the task's creator add one, and writes the activity", async () => {
        const result = await add("ordinary", handTask, "SOR", sorId)
        expect(result.error, result.error?.message).toBeNull()
        const rows = await rowsFor(handTask)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ kind: "SOR", record_id: sorId, added_by: ids.ordinary })
        const log = await svc().from("committee_task_logs").select("action, actor_id").eq("committee_task_id", handTask).eq("action", "REFERENCE_ADDED")
        expect(log.data).toHaveLength(1)
        expect(log.data[0].actor_id).toBe(ids.ordinary)
        const chat = await svc().from("committee_task_activity").select("type").eq("task_id", handTask)
        expect(chat.data.map((r) => r.type)).toContain("SYSTEM")
    })

    it("holds several, and refuses the same record twice", async () => {
        const second = await add("ordinary", handTask, "PURCHASE_REQUEST", requestId)
        expect(second.error, second.error?.message).toBeNull()
        const again = await add("ordinary", handTask, "SOR", sorId)
        expect(again.error).not.toBeNull()
        expect(again.error.code).toBe("23505")
        expect(await rowsFor(handTask)).toHaveLength(2)
    })

    it("refuses a Group Task manager who cannot see the task, and says it was not found (#1665)", async () => {
        const result = await add("hr", handTask, "SOR", stageSorId)
        expect(result.error).not.toBeNull()
        expect(result.error.code).toBe("42501")
        expect(result.error.message).toMatch(/not found/)
        expect(await rowsFor(handTask)).toHaveLength(2)
    })

    it("lets a Group Task manager who can see the task add one to a task they did not make", async () => {
        const member = await svc()
            .from("committee_task_members")
            .insert({ committee_task_id: handTask, employee_id: ids.head, task_description: `${MARKER} Check the stand` })
        expect(member.error, member.error?.message).toBeNull()
        const result = await add("head", handTask, "SOR", stageSorId)
        expect(result.error, result.error?.message).toBeNull()
    })

    it("refuses a member", async () => {
        const result = await add("outsider", handTask, "SOR", crypto.randomUUID())
        expect(result.error).not.toBeNull()
        expect(result.error.code).toBe("42501")
    })

    it("refuses a Reference to a record that does not exist", async () => {
        const result = await add("ordinary", handTask, "IPAS", crypto.randomUUID())
        expect(result.error).not.toBeNull()
        expect(result.error.code).toBe("22023")
    })

    it("refuses a Reference on a task an SOR stage created, through the function and straight into the table", async () => {
        const viaFunction = await add("dealOwner", stageTask, "SOR", sorId)
        expect(viaFunction.error).not.toBeNull()
        expect(viaFunction.error.code).toBe("55000")
        const direct = await svc()
            .from("committee_task_references")
            .insert({ committee_task_id: stageTask, kind: "SOR", record_id: sorId, added_by: ids.dealOwner })
        expect(direct.error).not.toBeNull()
        expect(await rowsFor(stageTask)).toHaveLength(0)
    })

    it("gives a signed-in person no direct write to the table", async () => {
        const client = await clientFor("ordinary")
        const insert = await client
            .from("committee_task_references")
            .insert({ committee_task_id: handTask, kind: "SOR", record_id: crypto.randomUUID(), added_by: ids.ordinary })
        expect(insert.error).not.toBeNull()
        expect(insert.error.code).toBe(RLS_VIOLATION)
    })
})


describe("reading References", () => {
    it("lets a member read them", async () => {
        const client = await clientFor("outsider")
        const { data, error } = await client.from("committee_task_references").select("id").eq("committee_task_id", handTask)
        expect(error).toBeNull()
        expect(data.length).toBe(3)
    })

    it("gives a person who cannot read the task no rows", async () => {
        const client = await clientFor("support")
        const { data, error } = await client.from("committee_task_references").select("id").eq("committee_task_id", handTask)
        // Without the table grant the read may raise instead; either way no row comes back.
        expect(error ? [] : data).toEqual([])
        const presence = await client.rpc("group_task_reference_presence", { p_task_id: handTask })
        expect(presence.error).toBeNull()
        expect(presence.data).toEqual([])
    })

    it("tells a record that exists from one that is gone, and nothing else about it", async () => {
        const client = await clientFor("ordinary")
        const rows = await rowsFor(handTask)
        const sorRef = rows.find((r) => r.record_id === requestId)

        const before = await client.rpc("group_task_reference_presence", { p_task_id: handTask })
        expect(before.error).toBeNull()
        const found = before.data.find((r) => r.reference_id === sorRef.id)
        expect(found.record_exists).toBe(true)
        expect(Object.keys(found).sort()).toEqual(["record_exists", "reference_id"])

        await svc().from("purchase_requests").update({ deleted_at: new Date().toISOString() }).eq("id", requestId)
        const after = await client.rpc("group_task_reference_presence", { p_task_id: handTask })
        expect(after.data.find((r) => r.reference_id === sorRef.id).record_exists).toBe(false)
        await svc().from("purchase_requests").update({ deleted_at: null }).eq("id", requestId)
    })

    it("does not let the Reference open a record the reader cannot read", async () => {
        // The member has no access to the SOR itself: the Reference gives none.
        const client = await clientFor("outsider")
        const { data } = await client.from("sales_opportunities").select("id").eq("id", sorId)
        expect(data).toEqual([])
    })
})

describe("removing a Reference", () => {
    it("refuses a member and leaves the row", async () => {
        const rows = await rowsFor(handTask)
        const result = await remove("outsider", rows[0].id)
        expect(result.error).not.toBeNull()
        expect(result.error.code).toBe("42501")
        expect(await rowsFor(handTask)).toHaveLength(rows.length)
    })

    it("lets the creator remove one, and writes the activity", async () => {
        const rows = await rowsFor(handTask)
        const result = await remove("ordinary", rows[0].id)
        expect(result.error, result.error?.message).toBeNull()
        expect(await rowsFor(handTask)).toHaveLength(rows.length - 1)
        const log = await svc().from("committee_task_logs").select("action").eq("committee_task_id", handTask).eq("action", "REFERENCE_REMOVED")
        expect(log.data).toHaveLength(1)
    })

    it("refuses a Group Task manager who cannot see the task (#1665)", async () => {
        const rows = await rowsFor(handTask)
        const result = await remove("hr", rows[0].id)
        expect(result.error).not.toBeNull()
        expect(result.error.code).toBe("42501")
        expect(await rowsFor(handTask)).toHaveLength(rows.length)
    })

    it("lets a Group Task manager who can see the task remove one", async () => {
        const rows = await rowsFor(handTask)
        const result = await remove("head", rows[0].id)
        expect(result.error, result.error?.message).toBeNull()
        expect(await rowsFor(handTask)).toHaveLength(rows.length - 1)
    })
})
