/**
 * Covered supplier names on the Canvass grid (#2000): what the screen offers and shows. That the
 * database sends no name is the policy tier's (2000-cover-names); here the fake holds letters, as a
 * covered Canvass does, and answers for the caller's own supplier.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"
import { stubPurchaseRequestItemRpcs } from "@/test/stubs/purchaseRequestItemRpc"
import { stubCanvassMoneyRpc } from "@/test/stubs/canvassRpc"
import { SampleAuthProvider } from "@/context/AuthContext"
import { canvassService } from "@/services/canvassService"
import CanvassGrid from "./CanvassGrid"

let purchaser
let request
let canvass
let own
let other
let asked

function show() {
  return renderWithProviders(
    <SampleAuthProvider user={{ id: purchaser.id, name: purchaser.name, accessRights: purchaser.accessRights }}>
      <CanvassGrid request={request} />
    </SampleAuthProvider>,
  )
}

const supplier = (name, order) =>
  db.seed("request_canvass_suppliers", { canvass_id: canvass.id, supplier_name: name, currency: "PHP", sort_order: order })

function seed(over = {}) {
  canvass = db.seed("request_canvasses", { request_id: request.id, number: "CNV_0001", ...over })
  own = supplier(over.covered ? "Supplier B" : "Redleaf Inc.", 2)
  other = supplier(over.covered ? "Supplier A" : "Ferno", 1)
  stubRpc("canvass_covered_own", () => ({
    suppliers: [{ supplier_id: own.id, supplier_name: "Redleaf Inc.", odoo_supplier_id: null, letter: "Supplier B" }],
    offers: [],
  }))
}

beforeEach(() => {
  purchaser = makeEmployee({ name: "Marco Dizon", accessRights: { purchasing: "full" } })
  const deal = makeOpportunity({ registered_by: purchaser.id })
  request = db.seed("purchase_requests", { opportunity_id: deal.id, created_by: purchaser.id, title: "S07983 supplies" })
  db.seed("purchase_request_items", { request_id: request.id, name: "Spine board", quantity: 1, unit: "pc", source: "new", requested_by: purchaser.id, status: "to_purchase" })
  stubCanvassMoneyRpc({ money: true })
  stubPurchaseRequestItemRpcs({ actorId: purchaser.id, side: "purchasing" })
  asked = []
  stubRpc("canvass_set_cover", (args) => {
    asked.push(args)
    return {}
  })
})

describe("covered names on the grid", () => {
  it("offers Cover names before the first winner and asks before doing it", async () => {
    seed()
    const user = setupUser()
    show()
    await user.click(await screen.findByRole("button", { name: "Cover names" }))
    expect(asked).toEqual([])
    await user.click(await screen.findByRole("button", { name: "Cover names", hidden: false }))
    await waitFor(() => expect(asked).toEqual([{ p_canvass_id: canvass.id, p_covered: true }]))
  })

  it("does not offer it once a winner was picked", async () => {
    seed({ first_winner_at: "2027-01-01T00:00:00Z" })
    show()
    await screen.findByRole("grid", { name: "Canvass" })
    expect(screen.queryByRole("button", { name: "Cover names" })).not.toBeInTheDocument()
  })

  it("shows the reader their own supplier and the letter for the rest, with links and files closed", async () => {
    seed({ covered: true })
    const user = setupUser()
    show()
    const mine = await screen.findByTestId(`supplier-${own.id}`)
    expect(mine).toHaveTextContent("Redleaf Inc.")
    expect(mine).toHaveTextContent("Others see Supplier B")
    expect(screen.getByTestId(`supplier-${other.id}`)).toHaveTextContent("Supplier A")
    expect(screen.getByText("Names covered")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Details, Supplier A, Spine board" }))
    expect(screen.getByText("Link and files are closed while names are covered.")).toBeInTheDocument()
    expect(screen.queryByRole("textbox", { name: /Source link/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Edit Supplier A" }))
    expect(await screen.findByText(/Only the person who added it can change it/)).toBeInTheDocument()
  })

  it("lets Purchasing show the names early", async () => {
    seed({ covered: true })
    const user = setupUser()
    show()
    await user.click(await screen.findByRole("button", { name: "Show names" }))
    await user.click(await screen.findByRole("button", { name: "Show names" }))
    await waitFor(() => expect(asked).toEqual([{ p_canvass_id: canvass.id, p_covered: false }]))
  })

  it("reads letters only for paper, even for who typed the supplier", async () => {
    seed({ covered: true })
    const read = await canvassService.get({ requestId: request.id, ownNames: false })
    expect(read.suppliers.map((s) => s.supplier_name)).toEqual(["Supplier A", "Supplier B"])
  })
})
