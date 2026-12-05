import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router"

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

/** The page's address, so a test can read where it sent the reader. */
function AddressProbe() {
  return <output data-testid="address">{useLocation().search}</output>
}

let grace
let opener
const seedRequest = (over = {}) =>
  db.seed("purchase_requests", { opportunity_id: null, approval_state: "waiting", created_by: opener.id, ...over })

const renderPage = (at = "/approvals/purchase-requests") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route
          path="/approvals/purchase-requests"
          element={
            <>
              <PurchaseRequestsApprovalPage />
              <AddressProbe />
            </>
          }
        />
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

  // Spec #1493: the tab works like the Leave and IPAS tabs.
  describe("deciding in the Approval Center, like the other tabs", () => {
    const rowOf = (id) => db.internal.rowsOf("purchase_requests").find((r) => r.id === id)
    const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString()

    it("approves from the row in one click, and the request leaves the list", async () => {
      stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
      const chairs = seedRequest({ title: "Chairs" })
      renderPage()
      await setupUser().click(await screen.findByRole("button", { name: "Approve Chairs" }))
      await waitFor(() => expect(rowOf(chairs.id).approval_state).toBe("approved"))
      expect(await screen.findByText(/No Purchase Request is waiting/)).toBeInTheDocument()
    })

    it("opens a review panel with the items, and Decline needs a reason", async () => {
      stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
      const chairs = seedRequest({ title: "Chairs", pr_number: "PR_0042" })
      db.seed("purchase_request_items", { request_id: chairs.id, name: "Office chair", quantity: 4, unit: "pc", source: "new", requested_by: opener.id })
      const user = setupUser()
      renderPage()
      await user.click(await screen.findByRole("button", { name: "Decline Chairs" }))

      const items = await screen.findByRole("list", { name: "Items on this request" })
      expect(within(items).getByText("Office chair")).toBeInTheDocument()
      expect(within(items).getByText(/4 pc/)).toBeInTheDocument()
      expect(screen.getByText(/You are on the Purchase Request approver list/)).toBeInTheDocument()

      const decline = screen.getByRole("button", { name: "Decline" })
      expect(decline).toBeDisabled()
      await user.type(screen.getByLabelText("Reason for declining"), "Still in stock")
      await user.click(decline)
      await waitFor(() => expect(rowOf(chairs.id).approval_state).toBe("declined"))
      expect(rowOf(chairs.id).approval_reason).toBe("Still in stock")
    })

    it("steps to the next request after an answer in the panel", async () => {
      stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
      seedRequest({ title: "Chairs", created_at: hoursAgo(3) })
      seedRequest({ title: "Cables", created_at: hoursAgo(1) })
      const user = setupUser()
      renderPage()
      await user.click(await screen.findByText("Chairs"))
      await user.click(await screen.findByRole("button", { name: "Approve" }))
      expect(await screen.findByRole("heading", { name: "Cables" })).toBeInTheDocument()
    })

    it("splits Active from Overdue at 48 hours", async () => {
      stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
      seedRequest({ title: "Old chairs", created_at: hoursAgo(72) })
      seedRequest({ title: "New cables", created_at: hoursAgo(2) })
      const user = setupUser()
      renderPage()
      await user.click(await screen.findByRole("tab", { name: /Overdue/ }))
      expect(screen.getByText("Old chairs")).toBeInTheDocument()
      expect(screen.queryByText("New cables")).not.toBeInTheDocument()
    })

    it("opens the request a notification names in the review panel", async () => {
      stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
      const chairs = seedRequest({ title: "Chairs" })
      renderPage(`/approvals/purchase-requests?record=${chairs.id}`)
      expect(await screen.findByRole("button", { name: "Open the request" })).toBeInTheDocument()
    })

    it("opens the request window when the request is no longer waiting", async () => {
      stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
      const done = seedRequest({ title: "Answered", approval_state: "approved" })
      renderPage(`/approvals/purchase-requests?record=${done.id}`)
      // One write: the panel's id leaves the address and the request window's takes its place.
      await waitFor(() => expect(screen.getByTestId("address").textContent).toBe(`?open=pr%3A${done.id}`))
    })
  })
})
