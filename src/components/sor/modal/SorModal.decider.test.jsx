/**
 * SOR-648 — a decision that starts waiting after the SOR window has already
 * asked must still show its Create / Skip card, with no reload. The app keeps a
 * read as fresh for 15 minutes (src/main.jsx); the usual test client keeps
 * nothing, which would hide this bug, so these tests use the app's setting.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, screen, waitFor } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"

import { renderWithProviders } from "../../../test/support"
import { waitForNetworkIdle } from "../../../test/network"
import { stubEdgeFunction } from "../../../test/msw/server"
import { stubActionRunRpcs } from "../../../test/stubs/actionRunRpc"
import {
  makeEmployee,
  makeFlowEdge,
  makeFlowSnapshot,
  makeFlowStage,
  makeSaleType,
  makeSalesFlow,
  makeStageAction,
  seedPipeline,
} from "../../../test/factories"
import { opportunityService } from "../../../services/opportunityService"
import OpportunityDetailsModal from "../OpportunityDetailsModal"

let authUser
vi.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const appLikeClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 15 * 60 * 1000, refetchOnWindowFocus: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  })

describe("SorModal — the Decider card", () => {
  let owner, evaluation, deal

  const openWindow = async (client) => {
    const view = renderWithProviders(
      <OpportunityDetailsModal isOpen onClose={() => {}} opportunity={deal} />,
      { client },
    )
    fireEvent.click(await screen.findByRole("button", { name: /^This stage/ }))
    await waitForNetworkIdle()
    return view
  }

  beforeEach(async () => {
    stubEdgeFunction("odoo-sor-lookup", { success: true, found: false, items: [] })
    stubActionRunRpcs()
    seedPipeline()
    owner = makeEmployee({ name: "Ben Cruz" })
    authUser = { id: owner.id, accessRights: { super_admin: "full" } }
    const saleType = makeSaleType({ name: "Flow" })
    const flow = makeSalesFlow({ sale_type_id: saleType.id })
    const lead = makeFlowStage({ flow_id: flow.id, name: "Lead", sort_order: 0 })
    evaluation = makeFlowStage({ flow_id: flow.id, name: "SO Evaluation", sort_order: 1 })
    makeFlowEdge(lead, evaluation)
    makeStageAction({
      stage_id: evaluation.id,
      kind: "create_group_task",
      config: {
        title: "Evaluation of Specification",
        confirmMode: "confirm",
        decider: [{ type: "role", role: "deal_owner" }],
        members: [{ employeeId: owner.id, taskDescription: "Evaluate" }],
      },
    })
    makeFlowSnapshot({ flow_id: flow.id })
    deal = await opportunityService.createOpportunity(
      {
        registration_date: "2026-03-01",
        lead_source: "LGU",
        client_name: "Quezon City Hall",
        project_title: "Fire truck supply",
        project_type: "SSP",
        sale_type_id: saleType.id,
        deal_owner_id: owner.id,
      },
      owner.id,
    )
  })

  it("shows Create as soon as the SOR is moved in the open window", async () => {
    await openWindow(appLikeClient())
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument()

    fireEvent.click(screen.getByText("SO Evaluation"))
    await waitFor(async () => {
      expect((await opportunityService.getOpportunityById(deal.id)).flow_stage_id).toBe(evaluation.id)
    })

    expect(await screen.findByText("Evaluation of Specification")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Create" })).toBeInTheDocument()
  })

  it("shows Create on reopening the window after the SOR was moved from somewhere else", async () => {
    const client = appLikeClient()
    const { unmount } = await openWindow(client)
    unmount()

    // The Board, or another person.
    await opportunityService.updateStatus(deal.id, evaluation.id, owner.id)

    await openWindow(client)
    expect(await screen.findByRole("button", { name: "Create" })).toBeInTheDocument()
  })
})
