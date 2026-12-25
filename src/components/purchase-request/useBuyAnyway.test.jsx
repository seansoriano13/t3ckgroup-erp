/**
 * Buy anyway (#1496, spec #1493): buying on a request that is waiting or declined asks first.
 * Approved, or no state at all, asks nothing. Cancel changes nothing.
 */
import { useEffect } from "react"
import { openRowNamed } from "@/test/openRequestedItem"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"
import { stubEdgeFunction, stubRpc } from "@/test/msw/server"
import { stubPurchaseRequestItemRpcs } from "@/test/stubs/purchaseRequestItemRpc"
import { MemoryRouter } from "react-router"
import RequestedItems from "./RequestedItems"
import { buyAnywayQuestion, useBuyAnyway } from "./useBuyAnyway"

describe("buyAnywayQuestion", () => {
  it("asks for a waiting request", () => {
    expect(buyAnywayQuestion({ state: "waiting" })).toBe("This request isn't approved yet. Buy anyway?")
  })
  it("names the approver and the reason for a declined one", () => {
    expect(buyAnywayQuestion({ state: "declined", by_name: "Grace", reason: "Too dear" })).toBe(
      "Grace declined this request: Too dear. Buy anyway?",
    )
  })
  it("asks nothing when approved, empty or unknown", () => {
    expect(buyAnywayQuestion({ state: "approved" })).toBeNull()
    expect(buyAnywayQuestion({ state: null })).toBeNull()
    expect(buyAnywayQuestion(null)).toBeNull()
  })
})

let salesperson, buyer, request

const SUGGESTIONS = {
  success: true,
  suggested: [{ id: 1, name: "P01111", state: "purchase", supplier: "Acme", lines: [{ product_id: 7, product_name: "Full Body Harness", quantity: 10, received: 0 }] }],
  others: [],
}

const setup = (approval) => {
  const opportunity = makeOpportunity({ registered_by: salesperson.id, deal_owner_id: salesperson.id })
  request = db.seed("purchase_requests", {
    opportunity_id: opportunity.id, created_by: salesperson.id, buyer_id: buyer.id, ...approval,
  })
  db.seed("purchase_request_members", { request_id: request.id, employee_id: salesperson.id, side: "sales" })
  db.seed("purchase_request_members", { request_id: request.id, employee_id: buyer.id, side: "purchasing" })
  request = { ...request, sales_reference: "S01237" }
  stubRpc("purchase_request_approval", () => ({
    state: request.approval_state ?? null,
    by_name: request.approval_by ? "Grace" : null,
    reason: request.approval_reason ?? null,
    can_answer: false,
  }))
  stubEdgeFunction("odoo-po-suggest", () => SUGGESTIONS)
  stubPurchaseRequestItemRpcs({ actorId: buyer.id, odoo: "found" })
  db.seed("purchase_request_items", {
    request_id: request.id, source: "new", name: "Full Body Harness", unit: "pc", quantity: 10,
    requested_by: salesperson.id, status: "to_purchase", odoo_product_id: 7,
  })
  renderWithProviders(<MemoryRouter><RequestedItems request={request} /></MemoryRouter>)
}

const pickAndAttach = async (user) => {
  const row = await openRowNamed("Full Body Harness")
  await user.click(within(row).getByRole("button", { name: "Attach P0" }))
  const dialog = await screen.findByRole("dialog")
  await user.click(await within(dialog).findByRole("button", { name: "Choose P01111" }))
  await user.click(within(dialog).getByRole("button", { name: "Attach P01111" }))
}

beforeEach(() => {
  salesperson = makeEmployee({ name: "Ana Reyes", department: "SALES" })
  buyer = makeEmployee({ name: "Ben Cruz", department: "OPERATIONS", accessRights: { purchasing: "full" } })
})

describe("Attach P0 on an unapproved request", () => {
  it("asks first on a waiting request; Cancel leaves the item as it was", async () => {
    setup({ approval_state: "waiting" })
    const user = setupUser()
    await pickAndAttach(user)
    expect(await screen.findByText("This request isn't approved yet. Buy anyway?")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    await new Promise((r) => setTimeout(r, 100))
    expect(db.rows("purchase_request_items")[0]).toMatchObject({ status: "to_purchase", po_number: null })
  })

  it("goes ahead after Buy anyway", async () => {
    setup({ approval_state: "waiting" })
    const user = setupUser()
    await pickAndAttach(user)
    await user.click(await screen.findByRole("button", { name: "Buy anyway" }))
    await waitFor(() => expect(db.rows("purchase_request_items")[0]).toMatchObject({ status: "purchased", po_number: "P01111" }))
  })

  it("names the approver and the reason on a declined request", async () => {
    const approver = makeEmployee({ name: "Grace" })
    setup({ approval_state: "declined", approval_by: approver.id, approval_reason: "Too dear" })
    await pickAndAttach(setupUser())
    expect(await screen.findByText("Grace declined this request: Too dear. Buy anyway?")).toBeInTheDocument()
  })

  it("asks nothing on an approved request", async () => {
    setup({ approval_state: "approved" })
    await pickAndAttach(setupUser())
    await waitFor(() => expect(db.rows("purchase_request_items")[0]).toMatchObject({ status: "purchased" }))
    expect(screen.queryByText(/Buy anyway/)).not.toBeInTheDocument()
  })

  it("asks nothing on a request from before approval", async () => {
    setup({ approval_state: null })
    await pickAndAttach(setupUser())
    await waitFor(() => expect(db.rows("purchase_request_items")[0]).toMatchObject({ status: "purchased" }))
    expect(screen.queryByText(/Buy anyway/)).not.toBeInTheDocument()
  })
})

describe("useBuyAnyway before the approval has been read", () => {
  it("reads it then asks, instead of going ahead silently", async () => {
    stubRpc("purchase_request_approval", () => ({ state: "waiting", by_name: null, reason: null, can_answer: false }))
    const seen = {}
    const go = vi.fn()
    const Probe = () => {
      const b = useBuyAnyway("req-1")
      useEffect(() => {
        seen.guard = b.guard
      })
      return b.dialog
    }
    renderWithProviders(<Probe />)
    seen.guard(go) // called before the useQuery read has landed
    expect(await screen.findByText("This request isn't approved yet. Buy anyway?")).toBeInTheDocument()
    expect(go).not.toHaveBeenCalled()
  })
})
