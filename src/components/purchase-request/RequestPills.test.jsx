/**
 * The Purchase Request's pills (#640): Buyer, SOR, Stage and Items for a
 * Project request, Type for a Direct one, and Take beside the Buyer pill.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"
import { stubProcurementQueueRpcs } from "@/test/stubs/procurementQueueRpc"
import { stubRpc } from "@/test/msw/server"
import { purchaseRequestService } from "@/services/purchaseRequestService"
import RequestPills from "./RequestPills"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

let buyer

beforeEach(() => {
  buyer = makeEmployee({ name: "Pia Buyer", department: "OPERATIONS", accessRights: { purchasing: "full" } })
  auth.user = buyer
  stubProcurementQueueRpcs({ actorId: buyer.id })
})

describe("RequestPills", () => {
  it("shows Type, not SOR, Stage and Items, for a Direct request", async () => {
    const direct = db.seed("purchase_requests", { opportunity_id: null, buyer_id: buyer.id, title: "Office chairs" })
    renderWithProviders(<RequestPills request={await purchaseRequestService.get(direct.id)} />)

    expect(screen.getByText("Type")).toBeInTheDocument()
    expect(screen.getByText("Direct")).toBeInTheDocument()
    expect(screen.queryByText("SOR")).not.toBeInTheDocument()
    expect(screen.queryByText("Take")).not.toBeInTheDocument()
  })

  it("shows the type's name, and lets the Requester change it to another type that is on", async () => {
    const [, , office] = db.seed("purchase_request_types", [
      { key: "project", label: "Project", sort: 10, active: true },
      { key: "direct", label: "Direct", sort: 20, active: true },
      { key: null, label: "Office supplies", sort: 30, active: true },
    ])
    const requester = makeEmployee({ name: "Rey Requester", department: "SALES" })
    auth.user = requester
    const direct = db.seed("purchase_requests", {
      opportunity_id: null,
      title: "Toner",
      created_by: requester.id,
      type_id: office.id,
    })
    let sent
    stubRpc("purchase_request_set_type", (args) => {
      sent = args
      return null
    })
    renderWithProviders(<RequestPills request={await purchaseRequestService.get(direct.id)} />)

    const pill = await screen.findByRole("button", { name: /Type\s+Office supplies/ })
    await setupUser().click(pill)
    await setupUser().click(await screen.findByRole("option", { name: /^Direct/ }))

    await waitFor(() => expect(sent).toEqual({ p_request_id: direct.id, p_type_id: db.rows("purchase_request_types")[1].id }))
  })

  it("keeps the Type read-only for someone who is neither the Requester nor Purchasing", async () => {
    db.seed("purchase_request_types", [
      { key: "project", label: "Project", sort: 10, active: true },
      { key: "direct", label: "Direct", sort: 20, active: true },
      { key: null, label: "Office supplies", sort: 30, active: true },
    ])
    const requester = makeEmployee({ name: "Rey Requester", department: "SALES" })
    auth.user = makeEmployee({ name: "Ola Other", department: "SALES" })
    const direct = db.seed("purchase_requests", { opportunity_id: null, title: "Toner", created_by: requester.id })
    renderWithProviders(<RequestPills request={await purchaseRequestService.get(direct.id)} />)

    expect(await screen.findByText("Type")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Type/ })).not.toBeInTheDocument()
  })

  it("offers an outline Take beside the Buyer pill, and Take assigns the Buyer", async () => {
    const sor = makeOpportunity({ sales_reference: "S01001", project_title: "Harbour lights" })
    const open = db.seed("purchase_requests", { opportunity_id: sor.id, buyer_id: null })
    renderWithProviders(<RequestPills request={await purchaseRequestService.get(open.id)} />)

    expect(screen.getByText("Buyer")).toBeInTheDocument()
    expect(screen.getByText("No Buyer")).toBeInTheDocument()
    expect(screen.getByText("S01001")).toBeInTheDocument()
    const take = screen.getByRole("button", { name: "Take" })
    expect(take.className).toMatch(/border/)

    await setupUser().click(take)
    await waitFor(() => expect(db.rows("purchase_requests")[0].buyer_id).toBe(buyer.id))
  })
})
