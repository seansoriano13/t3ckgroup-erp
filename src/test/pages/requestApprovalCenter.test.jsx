import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"

import PurchaseRequestsApprovalPage from "@/pages/approvals/purchase-requests"
import { renderWithProviders, setupUser } from "@/test/support"
import { db, updateRow } from "@/test/db/store"
import { makeEmployee, makeFlowStage, makeOpportunity } from "@/test/factories"
import { stubProcurementQueueRpcs } from "@/test/stubs/procurementQueueRpc"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

/**
 * Request approval (#1495, spec #1493): the Approval Center's Purchase Requests tab lists the requests
 * waiting for approval, for the Request approver list only. Lost deals drop out and come back by
 * themselves when the deal is reopened.
 */

let grace
let opener
const seedRequest = (over = {}) =>
  db.seed("purchase_requests", { opportunity_id: null, approval_state: "waiting", created_by: opener.id, ...over })

const renderPage = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={["/approvals/purchase-requests"]}>
      <Routes>
        <Route path="/approvals/purchase-requests" element={<PurchaseRequestsApprovalPage />} />
      </Routes>
    </MemoryRouter>,
  )

beforeEach(() => {
  opener = makeEmployee({ name: "Olive Opener" })
  grace = makeEmployee({ name: "Grace Approver" })
  auth.user = { ...grace, isRequestApprover: true }
})

describe("Approval Center, Purchase Requests", () => {
  it("lists waiting requests with who opened them", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    seedRequest({ title: "Chairs", pr_number: "PR_0042" })
    seedRequest({ title: "Already answered", approval_state: "approved" })
    seedRequest({ title: "Old one", approval_state: null })
    seedRequest({ title: "Binned", deleted_at: "2026-12-01T00:00:00Z" })
    renderPage()
    expect(await screen.findByText("Chairs")).toBeInTheDocument()
    expect(screen.getByText("PR_0042")).toBeInTheDocument()
    expect(screen.getByText("Olive Opener")).toBeInTheDocument()
    expect(screen.queryByText("Already answered")).not.toBeInTheDocument()
    expect(screen.queryByText("Old one")).not.toBeInTheDocument()
    expect(screen.queryByText("Binned")).not.toBeInTheDocument()
  })

  it("leaves out a request on a Lost deal, and lists it again once the deal is reopened", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    const lost = makeFlowStage({ name: "Closed Lost", is_terminal: true, terminal_outcome: "lost" })
    const open = makeFlowStage({ name: "Quoting" })
    const sor = makeOpportunity({ project_title: "Deal Z", flow_stage_id: lost.id })
    seedRequest({ opportunity_id: sor.id, title: null })
    const first = renderPage()
    expect(await screen.findByText(/No Purchase Request is waiting/)).toBeInTheDocument()
    expect(screen.queryByText("Deal Z")).not.toBeInTheDocument()
    first.unmount()

    updateRow("sales_opportunities", db.internal.rowsOf("sales_opportunities").find((r) => r.id === sor.id), { flow_stage_id: open.id })
    renderPage()
    expect(await screen.findByText("Deal Z")).toBeInTheDocument()
  })

  it("filters with the search box", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    seedRequest({ title: "Chairs" })
    seedRequest({ title: "Cables" })
    renderPage()
    await setupUser().type(await screen.findByLabelText("Search requests"), "cab")
    expect(document.body.textContent).toContain("Cables")
    expect(document.body.textContent).not.toContain("Chairs")
    expect(screen.queryByText("Chairs")).not.toBeInTheDocument()
  })

  it("says who it is for when the person is not on the list", async () => {
    auth.user = makeEmployee({ name: "Bea Buyer" })
    stubProcurementQueueRpcs({ actorId: auth.user.id, approver: false })
    seedRequest({ title: "Chairs" })
    renderPage()
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument()
    expect(screen.queryByText("Chairs")).not.toBeInTheDocument()
  })
})
