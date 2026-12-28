/** Request approval in the Purchase Request window (#1494, spec #1493), drawn like the IPAS "Your move" card. */
import { useEffect } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubProcurementQueueRpcs } from "@/test/stubs/procurementQueueRpc"
import RequestApprovalRail from "./RequestApprovalRail"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))
// A wide screen, so the rail sits beside the body as on a desktop (no "Your move" button to open first).
vi.mock("@/hooks/useScreenBand", () => ({ useIsPhone: () => false, useRoomy: () => true }))

let grace
const seedRequest = (over = {}) =>
  db.seed("purchase_requests", { opportunity_id: null, title: "Chairs", pr_number: "PR_0042", approval_state: "waiting", ...over })
const rowOf = (id) => db.internal.rowsOf("purchase_requests").find((r) => r.id === id)

const renderRail = (request) =>
  renderWithProviders(
    <RequestApprovalRail request={request}>
      <p>The request body</p>
    </RequestApprovalRail>,
  )
const card = async () => screen.findByRole("region", { name: "Your move" })

beforeEach(() => {
  grace = makeEmployee({ name: "Grace Approver" })
  auth.user = grace
})

describe("RequestApprovalRail", () => {
  it("shows the Request approval step as Next move, with no buttons, for someone off the list", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: false })
    renderRail(seedRequest())
    const rail = await card()
    expect(within(rail).getByText("Waiting for an approver on the list.")).toBeInTheDocument()
    expect(within(rail).getByText("Request approval")).toBeInTheDocument()
    expect(within(rail).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument()
    expect(within(rail).queryByRole("button", { name: "Decline" })).not.toBeInTheDocument()
    expect(screen.getByText("The request body")).toBeInTheDocument()
  })

  it("mounts the body once, so what a link opened in it stays open", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: false })
    let mounts = 0
    function Body() {
      useEffect(() => {
        mounts += 1
      }, [])
      return <p>The request body</p>
    }
    renderWithProviders(
      <RequestApprovalRail request={seedRequest()}>
        <Body />
      </RequestApprovalRail>,
    )
    await card()
    expect(screen.getByText("The request body")).toBeInTheDocument()
    expect(mounts).toBe(1)
  })

  it("shows only the body for a request opened before approval existed", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    renderRail(seedRequest({ approval_state: null }))
    expect(await screen.findByText("The request body")).toBeInTheDocument()
    await new Promise((res) => setTimeout(res, 50))
    expect(screen.queryByRole("region", { name: "Your move" })).not.toBeInTheDocument()
  })

  it("asks first, like signing an IPAS section, then approves and offers Decline to change the answer", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    const r = seedRequest()
    const user = setupUser()
    renderRail(r)
    await user.click(await within(await card()).findByRole("button", { name: "Approve" }))

    const confirm = await screen.findByRole("dialog")
    expect(within(confirm).getByText(/Approves PR_0042 · Chairs/)).toBeInTheDocument()
    expect(within(confirm).getByText("You sign as Grace Approver.")).toBeInTheDocument()
    await user.click(within(confirm).getByRole("button", { name: "Approve" }))

    await waitFor(() => expect(rowOf(r.id).approval_state).toBe("approved"))
    const rail = await card()
    expect(await within(rail).findByText(/Approved by Grace Approver/)).toBeInTheDocument()
    expect(within(rail).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument()
    expect(within(rail).getByRole("button", { name: "Decline" })).toBeInTheDocument()
  })

  it("asks for a reason to decline, shows it on the step, and offers Approve again", async () => {
    stubProcurementQueueRpcs({ actorId: grace.id, approver: true })
    const r = seedRequest()
    const user = setupUser()
    renderRail(r)
    await user.click(await within(await card()).findByRole("button", { name: "Decline" }))

    const dialog = await screen.findByRole("dialog")
    const send = within(dialog).getByRole("button", { name: "Decline" })
    expect(send).toBeDisabled()
    await user.type(within(dialog).getByLabelText("Reason for declining"), "Too dear")
    await user.click(send)

    await waitFor(() => expect(rowOf(r.id).approval_state).toBe("declined"))
    expect(rowOf(r.id).approval_reason).toBe("Too dear")
    const rail = await card()
    expect(await within(rail).findByText(/Declined by Grace Approver.*Too dear/)).toBeInTheDocument()
    expect(within(rail).getByRole("button", { name: "Approve" })).toBeInTheDocument()
  })
})
