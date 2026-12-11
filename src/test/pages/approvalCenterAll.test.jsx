import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router"

import AllApprovalsPage from "@/pages/approvals/all"
import PurchaseRequestsApprovalPage from "@/pages/approvals/purchase-requests"
import { renderWithProviders, renderHookWithQuery, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubProcurementQueueRpcs } from "@/test/stubs/procurementQueueRpc"
import { stubApprovalEngineRpcs } from "@/test/stubs/approvalEngineRpc"
import { useApprovalWaiting } from "@/components/approval/useApprovalEngine"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

/**
 * The Approval Center's All page (#1513, spec #1508): every Live Approval waiting for me in one list,
 * and each existing page as the same page narrowed to its type. Request approval is the Live type.
 */

function AddressProbe() {
  return <output data-testid="address">{useLocation().search}</output>
}

let grace
let opener
const seedRequest = (over = {}) =>
  db.seed("purchase_requests", { opportunity_id: null, approval_state: "waiting", created_by: opener.id, ...over })
const rowOf = (id) => db.internal.rowsOf("purchase_requests").find((r) => r.id === id)

const renderAll = (at = "/approvals/all") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/approvals/all" element={<><AllApprovalsPage /><AddressProbe /></>} />
        <Route path="/approvals/purchase-requests" element={<><PurchaseRequestsApprovalPage /><AddressProbe /></>} />
      </Routes>
    </MemoryRouter>,
  )

beforeEach(() => {
  opener = makeEmployee({ name: "Olive Opener" })
  grace = makeEmployee({ name: "Grace Approver" })
  auth.user = { ...grace, isRequestApprover: true }
})

describe("Approval Center, All", () => {
  it("lists a waiting Purchase Request, and answers from the row", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    const chairs = seedRequest({ title: "Chairs", pr_number: "PR_0042" })
    seedRequest({ title: "Done", approval_state: "approved" })
    renderAll()
    expect(await screen.findByText("Chairs")).toBeInTheDocument()
    expect(screen.getByText("Olive Opener")).toBeInTheDocument()
    expect(screen.queryByText("Done")).not.toBeInTheDocument()
    await setupUser().click(screen.getByRole("button", { name: "Approve Chairs" }))
    await waitFor(() => expect(rowOf(chairs.id).approval_state).toBe("approved"))
    expect(await screen.findByText("Nothing is waiting for your approval")).toBeInTheDocument()
  })

  it("opens on My team for a Super Admin; System-wide lists the rest", async () => {
    auth.user = { ...grace, isRequestApprover: true, isSuperAdmin: true }
    stubApprovalEngineRpcs({ actorId: grace.id, asked: (r) => r.title === "Mine" })
    seedRequest({ title: "Mine" })
    seedRequest({ title: "Another head's" })
    renderAll()
    expect(await screen.findByText("Mine")).toBeInTheDocument()
    expect(screen.queryByText("Another head's")).not.toBeInTheDocument()
    await setupUser().click(screen.getByText("System-wide"))
    expect(await screen.findByText("Another head's")).toBeInTheDocument()
  })

  it("opens a notification's record that is outside My team", async () => {
    auth.user = { ...grace, isRequestApprover: true, isSuperAdmin: true }
    stubApprovalEngineRpcs({ actorId: grace.id, asked: () => false })
    const chairs = seedRequest({ title: "Chairs" })
    renderAll(`/approvals/all?record=${chairs.id}`)
    expect(await screen.findByRole("list", { name: "Steps" })).toBeInTheDocument()
  })

  it("shows no My team switch to someone who is not a Super Admin", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    seedRequest({ title: "Chairs" })
    renderAll()
    expect(await screen.findByText("Chairs")).toBeInTheDocument()
    expect(screen.queryByText("System-wide")).not.toBeInTheDocument()
  })

  it("lists the oldest first", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    seedRequest({ title: "Newer", created_at: new Date(Date.now() - 3600_000).toISOString() })
    seedRequest({ title: "Older", created_at: new Date(Date.now() - 5 * 3600_000).toISOString() })
    renderAll()
    await screen.findByText("Newer")
    const order = screen.getAllByText(/^(Older|Newer)$/).map((n) => n.textContent)
    expect(order).toEqual(["Older", "Newer"])
  })

  it("shows 25 at a time, with a page bar for the rest", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    for (let i = 1; i <= 30; i++) {
      const n = String(i).padStart(2, "0")
      seedRequest({ title: `Item ${n}`, created_at: new Date(Date.now() - (40 - i) * 3600_000).toISOString() })
    }
    renderAll()
    expect(await screen.findByText("Item 01")).toBeInTheDocument()
    expect(screen.getByText("Item 25")).toBeInTheDocument()
    expect(screen.queryByText("Item 26")).not.toBeInTheDocument()
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument()
    await setupUser().click(screen.getByRole("button", { name: "Next page" }))
    expect(await screen.findByText("Item 30")).toBeInTheDocument()
    expect(screen.queryByText("Item 01")).not.toBeInTheDocument()
  })

  it("is not for someone with nothing to approve", async () => {
    auth.user = makeEmployee({ name: "Bea Buyer" })
    stubApprovalEngineRpcs({ actorId: auth.user.id, approver: false })
    seedRequest({ title: "Chairs" })
    renderAll()
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument()
    expect(screen.queryByText("Chairs")).not.toBeInTheDocument()
  })

  it("shows nothing while the type is not Live", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id, mode: "off" })
    seedRequest({ title: "Chairs" })
    renderAll()
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument()
    expect(screen.queryByText("Chairs")).not.toBeInTheDocument()
  })

  it("opens a review panel with the shared parts, and Decline needs a reason", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    const chairs = seedRequest({ title: "Chairs", pr_number: "PR_0042" })
    db.seed("purchase_request_items", { request_id: chairs.id, name: "Office chair", quantity: 4, unit: "pc", source: "new", requested_by: opener.id })
    const user = setupUser()
    renderAll()
    await user.click(await screen.findByText("Chairs"))

    const items = await screen.findByRole("list", { name: "Items on this request" })
    expect(within(items).getByText("Office chair")).toBeInTheDocument()
    const steps = await screen.findByRole("list", { name: "Steps" })
    expect(within(steps).getByText("Approve")).toBeInTheDocument()
    expect(within(steps).getByText("Waiting")).toBeInTheDocument()
    expect(screen.getByText(/You are on the Purchase Request approver list/)).toBeInTheDocument()

    const decline = await screen.findByRole("button", { name: "Decline" })
    expect(decline).toBeDisabled()
    await user.type(screen.getByLabelText("Reason for declining"), "Still in stock")
    await user.click(decline)
    await waitFor(() => expect(rowOf(chairs.id).approval_state).toBe("declined"))
    expect(rowOf(chairs.id).approval_reason).toBe("Still in stock")
  })

  it("steps to the next one after an answer in the panel", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    seedRequest({ title: "Chairs", created_at: new Date(Date.now() - 3 * 3600_000).toISOString() })
    seedRequest({ title: "Cables", created_at: new Date(Date.now() - 3600_000).toISOString() })
    const user = setupUser()
    renderAll()
    await user.click(await screen.findByText("Chairs"))
    await user.click(await screen.findByRole("button", { name: "Approve" }))
    expect(await screen.findByRole("heading", { name: "Cables" })).toBeInTheDocument()
  })

  it("opens the Approval a notification names, and the record window when already answered", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    const chairs = seedRequest({ title: "Chairs" })
    const first = renderAll(`/approvals/all?record=${chairs.id}`)
    expect(await screen.findByRole("heading", { name: "Chairs" })).toBeInTheDocument()
    first.unmount()

    const done = seedRequest({ title: "Answered", approval_state: "approved" })
    renderAll(`/approvals/all?record=${done.id}`)
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe(`?open=pr%3A${done.id}`))
  })

  it("is the same page narrowed on the old address once the type is Live", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    seedRequest({ title: "Chairs" })
    renderAll("/approvals/purchase-requests")
    expect(await screen.findByText("Chairs")).toBeInTheDocument()
    expect(screen.getByRole("tab", { name: /All Pending/ })).toBeInTheDocument()
  })

  it("keeps the old page while the type is not Live", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id, mode: "off" })
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    seedRequest({ title: "Chairs" })
    renderAll("/approvals/purchase-requests")
    expect(await screen.findByText("Chairs")).toBeInTheDocument()
  })
})

describe("the sidebar count", () => {
  it("equals the list, and drops when an Approval is answered", async () => {
    stubApprovalEngineRpcs({ actorId: grace.id })
    const a = seedRequest({ title: "Chairs" })
    seedRequest({ title: "Cables" })
    const { result, client } = renderHookWithQuery(() => useApprovalWaiting(auth.user))
    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    db.internal.rowsOf("purchase_requests").find((r) => r.id === a.id).approval_state = "approved"
    await client.invalidateQueries()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
  })
})
