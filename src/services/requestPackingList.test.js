import { beforeEach, describe, expect, it } from "vitest"
import { opportunityService } from "./opportunityService"
import { db } from "@/test/db/store"
import {
  makeEmployee,
  makeFlowEdge,
  makeFlowSnapshot,
  makeFlowStage,
  makeOpportunity,
  makeSaleType,
  makeSalesFlow,
  makeStageAction,
  seedPipeline,
} from "@/test/factories"
import { stubActionRunRpcs } from "@/test/stubs/actionRunRpc"

/**
 * Request Packing List was retired in #1538: an older Flow Snapshot that still has the action moves normally and skips it.
 * (Was #464) through a real Stage move, against the fake database: the move runs the
 * action's `sor_run_stage_actions` branch (re-implemented on the store in actionRunRpc.js) and the
 * Optional Action path calls `sor_request_packing_list` after a Decider's Create. That the real plpgsql
 * does the same, and who may call it, is the policy tier's (101-request-packing-list).
 */
describe("A retired Request Packing List action (#1538)", () => {
  let owner, packer, other, lead, packing, saleType

  beforeEach(() => {
    seedPipeline()
    stubActionRunRpcs()
    owner = makeEmployee({ name: "Ben Cruz", department: "SALES" })
    packer = makeEmployee({ name: "Pia Reyes", department: "OPERATIONS" })
    other = makeEmployee({ name: "Omar Diaz", department: "OPERATIONS" })
    saleType = makeSaleType({ name: "Government" })
    const flow = makeSalesFlow({ sale_type_id: saleType.id })
    lead = makeFlowStage({ flow_id: flow.id, name: "Lead", sort_order: 0 })
    packing = makeFlowStage({ flow_id: flow.id, name: "Project Delivery", sort_order: 1 })
    makeFlowEdge(lead, packing)
    db.seed("ipas_signer_lists", { list_key: "transmittal_warehouse", employee_id: packer.id })
  })

  const dealOnLead = () => {
    const snapshot = makeFlowSnapshot({ flow_id: lead.flow_id })
    return makeOpportunity({
      registered_by: owner.id,
      deal_owner_id: owner.id,
      sales_reference: "S00464",
      sale_type_id: saleType.id,
      flow_stage_id: lead.id,
      flow_snapshot_id: snapshot.id,
    })
  }

  const listsOf = (deal) => db.internal.rowsOf("packing_lists").filter((p) => p.opportunity_id === deal.id)
  const toldOf = (deal) =>
    db.internal
      .rowsOf("notifications")
      .filter((n) => n.type === "PACKING_LIST_REQUESTED" && listsOf(deal).some((p) => p.id === n.reference_id))
      .map((n) => n.recipient_id)
      .sort()
  const runOf = (deal, action) => db.internal.rowsOf("sor_action_runs").find((r) => r.opportunity_id === deal.id && r.action_id === action.id)

  it("moves normally, with no draft, no notification, no run and no failure", async () => {
    makeStageAction({ stage_id: packing.id, kind: "request_packing_list", config: {} })
    const deal = dealOnLead()

    const moved = await opportunityService.updateStatus(deal.id, packing.id, owner.id)

    expect(moved.failedStageActions).toEqual([])
    expect(db.internal.rowsOf("sales_opportunities").find((o) => o.id === deal.id).flow_stage_id).toBe(packing.id)
    expect(listsOf(deal)).toHaveLength(0)
    expect(toldOf(deal)).toEqual([])
    expect(db.internal.rowsOf("sor_action_runs").filter((r) => r.opportunity_id === deal.id)).toHaveLength(0)
  })

  it("leaves no question waiting when the retired action was an Optional Action", async () => {
    makeStageAction({ stage_id: packing.id, kind: "request_packing_list", config: { confirmMode: "confirm" } })
    const deal = dealOnLead()

    await opportunityService.updateStatus(deal.id, packing.id, owner.id)

    expect(await opportunityService.getPendingActionsForActor(deal.id, owner.id)).toHaveLength(0)
    expect(
      db.internal.rowsOf("notifications").filter((n) => n.type === "OPPORTUNITY_ACTION_DECISION_DUE"),
    ).toHaveLength(0)
  })

  it("still runs the other Stage Actions on the same Stage", async () => {
    makeStageAction({ stage_id: packing.id, kind: "request_packing_list", config: {} })
    const task = makeStageAction({ stage_id: packing.id, kind: "create_individual_task", config: { title: "Pack" } })
    const deal = dealOnLead()

    const moved = await opportunityService.updateStatus(deal.id, packing.id, owner.id)

    expect(moved.failedStageActions).toEqual([])
    expect(runOf(deal, task)).toMatchObject({ outcome: "created" })
  })
})
