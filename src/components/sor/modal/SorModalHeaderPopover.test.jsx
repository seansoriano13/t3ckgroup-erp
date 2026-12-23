/** Spec #1471: the stage ribbon behind its chip (phones, short screens), and the Delete question. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, screen, waitFor } from "@testing-library/react"

import { renderWithProviders, setupUser } from "../../../test/support"
import { makeEmployee, makeOpportunity } from "../../../test/factories"
import { stubRpc } from "../../../test/msw/server"
import OpportunityDetailsModal from "../OpportunityDetailsModal"
import SorModalHeader from "./SorModalHeader"
import { opportunityService } from "../../../services/opportunityService"
import { salesFlowService } from "../../../services/salesFlowService"

let authUser = { id: "mover", accessRights: { super_admin: "full" } }
vi.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const stages = [
  { id: "s1", name: "Lead", sort_order: 0 },
  { id: "s2", name: "Costing", sort_order: 1 },
]
const canvas = { flow: { id: "f1", won_stage_id: null }, stages, edges: [] }

const headerProps = (over = {}) => ({
  opportunity: { id: "opp-1", status: "LEAD", sale_type_id: "t1", flow_stage_id: "s2", deal_owner_id: "mover", project_title: "Job", client_name: "Client" },
  isEditing: false,
  editForm: {},
  setEditForm: () => {},
  updateMutation: { isPending: false, mutate: vi.fn() },
  deleteMutation: { isPending: false, mutate: vi.fn() },
  stageMutation: { isPending: false, mutate: vi.fn() },
  onClose: () => {},
  isFlowDeal: true,
  flowCanvas: canvas,
  currentFlowStage: stages[1],
  pipelineStages: [],
  checklist: [],
  isOpen: true,
  canEdit: true,
  ...over,
})

describe("SOR header on a phone", () => {
  let original
  beforeEach(() => {
    original = window.matchMedia
    window.matchMedia = (query) => ({
      matches: query.includes("max-width: 767"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })
  })
  afterEach(() => {
    window.matchMedia = original
    vi.restoreAllMocks()
  })

  it("keeps the Revert Keep/Remove dialog open through a press, and reverts with the choice", async () => {
    vi.spyOn(salesFlowService, "getFlow").mockResolvedValue(canvas)
    vi.spyOn(opportunityService, "getVisitsForRevert").mockResolvedValue([
      { sequence: 2, left_at: null, undone_at: null, entered_by: "mover" },
      { sequence: 1, left_at: "t", undone_at: null, entered_by: "mover" },
    ])
    vi.spyOn(opportunityService, "revertNeedsProgressChoice").mockResolvedValue(true)
    const revert = vi.spyOn(opportunityService, "revertStage").mockResolvedValue({ id: "opp-1" })
    const user = setupUser()
    renderWithProviders(<SorModalHeader {...headerProps()} />)

    await user.click(screen.getByRole("button", { name: /open the stage ribbon/i }))
    await user.click(await screen.findByRole("button", { name: /revert to last stage/i }))
    await user.click(await screen.findByRole("radio", { name: /remove progress/i }))
    await user.click(screen.getByRole("button", { name: "Confirm revert" }))

    await waitFor(() => expect(revert).toHaveBeenCalledWith("opp-1", "remove"))
    await waitFor(() => expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument())
  })

  it("shows no verdict on a closed SOR, even with conditions unmet", () => {
    const props = { missingRequiredStageFields: [{ id: "f", label: "Award date" }] }
    const { unmount } = renderWithProviders(<SorModalHeader {...headerProps(props)} />)
    expect(screen.getByText("Blocked: 1")).toBeInTheDocument()
    unmount()
    renderWithProviders(<SorModalHeader {...headerProps({ ...props, currentFlowStage: { ...stages[1], is_terminal: true } })} />)
    expect(screen.queryByText("Blocked: 1")).not.toBeInTheDocument()
  })
})

describe("Delete SOR question", () => {
  afterEach(() => vi.restoreAllMocks())

  it("←/→ do not step to another SOR while it is open, and it deletes the SOR it asked about", async () => {
    stubRpc("sor_can_edit_opportunity", () => true)
    authUser = { id: makeEmployee().id, accessRights: { super_admin: "full" } }
    const deal = makeOpportunity({ status: "QUALIFIED", sales_reference: "S01234" })
    const onNavigate = vi.fn()
    const remove = vi.spyOn(opportunityService, "deleteOpportunity").mockResolvedValue({})
    const user = setupUser()
    renderWithProviders(
      <OpportunityDetailsModal isOpen onClose={() => {}} opportunity={deal} siblingIds={[deal.id, "next-id"]} onNavigate={onNavigate} />,
    )
    await screen.findByRole("button", { name: /^This stage/ })
    fireEvent.keyDown(window, { key: "ArrowRight" })
    expect(onNavigate).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole("button", { name: "More actions" }))
    await user.click(await screen.findByRole("menuitem", { name: /delete sor/i }))
    const confirm = await screen.findByRole("button", { name: "Confirm Deletion" })
    fireEvent.keyDown(confirm, { key: "ArrowRight" })
    expect(onNavigate).toHaveBeenCalledTimes(1)

    await user.click(confirm)
    await waitFor(() => expect(remove).toHaveBeenCalledWith(deal.id, authUser.id))
  })
})
