/** The approval section in the Purchase Request window (#1494, spec #1493). */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubProcurementQueueRpcs } from "@/test/stubs/procurementQueueRpc"
import RequestApproval from "./RequestApproval"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

let grace
const seedRequest = (over = {}) => db.seed("purchase_requests", { opportunity_id: null, title: "Chairs", approval_state: "waiting", ...over })

beforeEach(() => {
  grace = makeEmployee({ name: "Grace Approver" })
  auth.user = grace
})

describe("RequestApproval", () => {
  it("shows Waiting for approval, with no buttons for someone off the list", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: false })
    const r = seedRequest()
    renderWithProviders(<RequestApproval requestId={r.id} />)
    expect(await screen.findByText("Waiting for approval")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Decline" })).not.toBeInTheDocument()
  })

  it("shows nothing for a request opened before approval existed", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    const r = seedRequest({ approval_state: null })
    const { container } = renderWithProviders(<RequestApproval requestId={r.id} />)
    await new Promise((res) => setTimeout(res, 50))
    expect(container).toBeEmptyDOMElement()
  })

  it("lets an approver approve, then offers Decline to change the answer", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    const r = seedRequest()
    renderWithProviders(<RequestApproval requestId={r.id} />)
    await setupUser().click(await screen.findByRole("button", { name: "Approve" }))
    expect(await screen.findByText(/Approved by Grace Approver/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Decline" })).toBeInTheDocument()
  })

  it("asks for a reason to decline, and shows it", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    const r = seedRequest()
    const user = setupUser()
    renderWithProviders(<RequestApproval requestId={r.id} />)
    await user.click(await screen.findByRole("button", { name: "Decline" }))
    expect(screen.getByRole("button", { name: "Send decline" })).toBeDisabled()
    await user.type(screen.getByLabelText("Reason for declining"), "Too dear")
    await user.click(screen.getByRole("button", { name: "Send decline" }))
    expect(await screen.findByText(/Declined by Grace Approver/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText("Too dear")).toBeInTheDocument())
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument()
  })
})
