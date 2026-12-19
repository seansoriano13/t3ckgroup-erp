/**
 * E11: an Employee Group's Teams count in an SOR action run's decider and in a Stage
 * Gate's assignment condition, as they do everywhere else in the app.
 * 20270115120900_employee_group_teams_count.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const team = `E11 TEAM ${Date.now()}`
let oldSubDepartment
let saleTypeId, flowId, stageA, stageB, actionId, groupId, sorId

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120900_employee_group_teams_count.sql", "utf8"))
    await ensureCastLoaded()
    oldSubDepartment = (await svc().from("employees").select("sub_department").eq("id", ids.outsider).single()).data.sub_department
    // The Team as typed on the employee record, in other case and with a stray space.
    await svc().from("employees").update({ sub_department: ` ${team.toLowerCase()}` }).eq("id", ids.outsider)

    const group = await svc().from("employee_groups").insert({ name: `${MARKER} E11 group` }).select("id").single()
    if (group.error) throw group.error
    groupId = group.data.id
    const t = await svc().from("employee_group_teams").insert({ group_id: groupId, team })
    if (t.error) throw t.error

    saleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} E11` }).select("id").single()).data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    stageA = (await svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} A`, sort_order: 1, is_terminal: false }).select("id").single()).data.id
    stageB = (await svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} B`, sort_order: 2, is_terminal: false }).select("id").single()).data.id
    const edge = await svc().from("flow_edges").insert({ flow_id: flowId, from_stage_id: stageA, to_stage_id: stageB })
    if (edge.error) throw edge.error
    actionId = (await svc().from("flow_stage_actions").insert({ stage_id: stageA, kind: "create_individual_task" }).select("id").single()).data.id
    const cond = await svc().from("stage_conditions").insert({
        stage_id: stageA,
        kind: "assignment",
        label: `${MARKER} someone from the group`,
        is_required: true,
        config: { who: [{ type: "group", id: groupId }] },
    })
    if (cond.error) throw cond.error
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageA })
})

afterAll(async () => {
    await svc().from("employees").update({ sub_department: oldSubDepartment }).eq("id", ids.outsider)
    await svc().from("sor_action_runs").delete().eq("opportunity_id", sorId)
    await svc().from("sales_opportunity_members").delete().eq("opportunity_id", sorId)
    await svc().from("sor_stage_visits").delete().eq("opportunity_id", sorId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    await svc().from("stage_conditions").delete().eq("stage_id", stageA)
    await svc().from("flow_stage_actions").delete().eq("id", actionId)
    await svc().from("flow_edges").delete().eq("flow_id", flowId)
    await svc().from("flow_stages").delete().in("id", [stageA, stageB])
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
    await svc().from("employee_groups").delete().eq("id", groupId)
})

describe("Employee Group Teams count (E11)", () => {
    it("lets someone in one of the group's Teams decide an action run", async () => {
        const run = await svc()
            .from("sor_action_runs")
            .insert({ opportunity_id: sorId, stage_id: stageA, action_id: actionId, decider: [{ type: "group", id: groupId }] })
            .select("id")
            .single()
        if (run.error) throw run.error
        const teamMember = await clientFor("outsider")
        const { error } = await teamMember.rpc("sor_decide_action_run", { p_run_id: run.data.id, p_decision: "skip", p_actor_id: ids.outsider })
        expect(error).toBeNull()
    })

    it("still keeps out someone outside the group", async () => {
        await svc().from("sor_action_runs").delete().eq("opportunity_id", sorId)
        const run = await svc()
            .from("sor_action_runs")
            .insert({ opportunity_id: sorId, stage_id: stageA, action_id: actionId, decider: [{ type: "group", id: groupId }] })
            .select("id")
            .single()
        if (run.error) throw run.error
        const other = await clientFor("ordinary")
        const { error } = await other.rpc("sor_decide_action_run", { p_run_id: run.data.id, p_decision: "skip", p_actor_id: ids.ordinary })
        expect(error?.message).toMatch(/not a decider/)
    })

    it("holds the stage move until a member is assigned, then counts a Team member", async () => {
        const owner = await clientFor("dealOwner")
        const blocked = await owner.from("sales_opportunities").update({ flow_stage_id: stageB }).eq("id", sorId).select("id")
        expect(blocked.error?.message).toMatch(/missing/)

        const member = await svc().from("sales_opportunity_members").insert({ opportunity_id: sorId, employee_id: ids.outsider })
        if (member.error) throw member.error
        const moved = await owner.from("sales_opportunities").update({ flow_stage_id: stageB }).eq("id", sorId).select("id")
        expect(moved.error).toBeNull()
        expect((await svc().from("sales_opportunities").select("flow_stage_id").eq("id", sorId).single()).data.flow_stage_id).toBe(stageB)
    })
})
