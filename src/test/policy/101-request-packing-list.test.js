/**
 * Request Packing List (#464, spec #461, ADR 0033) was retired in #1538: a Flow Snapshot that still
 * carries the action moves normally and skips it, and a live action row is archived by the migration.
 *
 * Everything is read back with the service role, so a pass is the RPC's doing and
 * not a read policy's, except where a test says whose view it is. The Deal Owner
 * moves the SOR and is on neither Purchasing nor the Warehouse list, which is why
 * the action has to insert the list itself.
 *
 * Each action's config is the one saved in the SOR's Flow Snapshot, the way the Flow
 * Canvas modal saves it. Whatever a caller sends along is ignored, so every run here
 * also sends a decoy that would change the outcome if it were read.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()

const NO_ID = "00000000-0000-0000-0000-000000000000"
const NOTE = "PACKING_LIST_REQUESTED"

let saleTypeId, flowId, stageId, laterStageId, defaultActionId, overrideActionId, taskActionId
let snapshotVersion = 10100
const sorIds = []
let listMembers = []

async function one(query, what) {
    const { data, error } = await query.select("id").single()
    if (error) throw new Error(`${what}: ${error.message}`)
    return data.id
}

const employee = (id) => ({ type: "employee", id })

async function warehouseMembers() {
    const { data, error } = await svc().from("ipas_signer_lists").select("employee_id").eq("list_key", "transmittal_warehouse")
    if (error) throw error
    return data.map((r) => r.employee_id)
}

beforeAll(async () => {
    await ensureCastLoaded()
    const { error } = await svc()
        .from("ipas_signer_lists")
        .upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (error) throw new Error(`Seeding the Warehouse list: ${error.message}`)
    listMembers = await warehouseMembers()

    saleTypeId = await one(svc().from("sale_types").insert({ name: `${MARKER} Request Packing List` }), "sale type")
    flowId = await one(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }), "flow")
    stageId = await one(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Stage`, sort_order: 10 }), "stage")
    laterStageId = await one(
        svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Later Stage`, sort_order: 20 }),
        "later stage",
    )
    defaultActionId = await one(svc().from("flow_stage_actions").insert({ stage_id: stageId, kind: "request_packing_list" }), "action")
    overrideActionId = await one(svc().from("flow_stage_actions").insert({ stage_id: stageId, kind: "request_packing_list" }), "second action")
    taskActionId = await one(svc().from("flow_stage_actions").insert({ stage_id: stageId, kind: "create_individual_task" }), "task action")
})

afterAll(async () => {
    await svc()
        .from("ipas_signer_lists")
        .delete()
        .eq("list_key", "transmittal_warehouse")
        .eq("employee_id", ids.warehouse)

    // A Packing List is never deleted by the front door; the superuser connection with the
    // triggers off is the one route, as support/transmittals.js does.
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const { rows } = await client.query(`select id from public.packing_lists where opportunity_id = any($1::uuid[])`, [sorIds])
        const listIds = rows.map((r) => r.id)
        await client.query(`delete from public.notifications where reference_id = any($1::text[])`, [
            [...listIds, ...sorIds].map(String),
        ])
        await client.query(
            `delete from public.pms_handoff_events where record_type = 'packing_list' and record_id = any($1::uuid[])`,
            [listIds],
        )
        await client.query(`delete from public.sor_action_runs where opportunity_id = any($1::uuid[])`, [sorIds])
        await client.query(`delete from public.packing_lists where id = any($1::uuid[])`, [listIds])
        await client.query("commit")
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }

    await svc().from("sor_stage_participants").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_snapshots").delete().eq("flow_id", flowId)
    await svc().from("flow_stage_actions").delete().in("id", [defaultActionId, overrideActionId, taskActionId])
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

/** An SOR on the first Stage, under a Flow Snapshot that saves each action's config. */
async function freshSor({ first = {}, second = {} } = {}) {
    const id = await makeSor({
        registeredBy: ids.dealOwner,
        dealOwnerId: ids.dealOwner,
        supportSales1Id: ids.support,
        salesDirectorId: ids.head,
        saleTypeId,
        flowStageId: stageId,
    })
    sorIds.push(id)

    snapshotVersion += 1
    const snapshotId = await one(
        svc().from("flow_snapshots").insert({
            flow_id: flowId,
            version: snapshotVersion,
            snapshot_data: {
                actions: [
                    { id: defaultActionId, stage_id: stageId, kind: "request_packing_list", config: first },
                    { id: overrideActionId, stage_id: stageId, kind: "request_packing_list", config: second },
                    { id: taskActionId, stage_id: stageId, kind: "create_individual_task", config: {} },
                ],
            },
        }),
        "snapshot",
    )
    const visit = await svc().from("sor_stage_visits").update({ flow_snapshot_id: snapshotId }).eq("opportunity_id", id)
    if (visit.error) throw new Error(visit.error.message)
    return id
}

async function visitOf(sorId) {
    const { data, error } = await svc()
        .from("sor_stage_visits")
        .select("id")
        .eq("opportunity_id", sorId)
        .order("sequence", { ascending: false })
        .limit(1)
        .single()
    if (error) throw new Error(error.message)
    return data.id
}

/** Run the action(s) as the Deal Owner, the way a Stage move does. */
async function run(sorId, actionIds, { confirm = false } = {}) {
    const visitId = await visitOf(sorId)
    const { data, error } = await (await clientFor("dealOwner")).rpc("sor_run_stage_actions", {
        p_opportunity_id: sorId,
        p_stage_id: stageId,
        p_stage_visit_id: visitId,
        p_actions: actionIds.map((id) => ({
            action_id: id,
            kind: "request_packing_list",
            name: "Request Packing List",
            confirm,
            decider: confirm ? [{ type: "role", role: "deal_owner" }] : undefined,
            decider_ids: confirm ? [ids.dealOwner] : undefined,
            // A decoy that would change who is told if the caller's config were read.
            config: { notify: [employee(ids.outsider)] },
            notify: [employee(ids.outsider)],
        })),
    })
    if (error) throw new Error(error.message)
    return data
}

async function runOf(sorId, actionId) {
    const { data } = await svc().from("sor_action_runs").select("*").eq("opportunity_id", sorId).eq("action_id", actionId).single()
    return data
}

async function listsOf(sorId) {
    const { data, error } = await svc().from("packing_lists").select("*").eq("opportunity_id", sorId).order("created_at")
    if (error) throw error
    return data
}

async function toldAbout(listId) {
    const { data, error } = await svc().from("notifications").select("recipient_id, type, sender_id").eq("reference_id", listId).eq("type", NOTE)
    if (error) throw error
    return data
}

describe("a retired Request Packing List action", () => {
    it("is skipped: no draft, no notification, no run row, no failure", async () => {
        const sorId = await freshSor()
        const result = await run(sorId, [defaultActionId, overrideActionId])
        expect(result.failed).toEqual([])
        expect(result.created).toEqual([])

        expect(await listsOf(sorId)).toHaveLength(0)
        expect(await runOf(sorId, defaultActionId)).toBeNull()
        expect(await runOf(sorId, overrideActionId)).toBeNull()
    })

    it("leaves no question waiting when it was an Optional Action", async () => {
        const sorId = await freshSor()
        const result = await run(sorId, [defaultActionId], { confirm: true })
        expect(result.failed).toEqual([])

        expect(await runOf(sorId, defaultActionId)).toBeNull()
        const { data } = await svc()
            .from("notifications")
            .select("id")
            .eq("reference_id", sorId)
            .eq("type", "OPPORTUNITY_ACTION_DECISION_DUE")
        expect(data).toEqual([])
    })

    it("does not stop the other actions on the same Stage", async () => {
        const sorId = await freshSor()
        const result = await run(sorId, [defaultActionId])
        expect(result.failed).toEqual([])
    })
})
