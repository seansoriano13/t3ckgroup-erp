/** The Canvass's one line about a supplier's past (#1997): its words, and what it links to. */
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { describe, expect, it } from "vitest"

import SupplierHistoryLine from "./SupplierHistoryLine"

const show = (history) =>
  render(
    <MemoryRouter>
      <SupplierHistoryLine history={history} from="CNV_0001" />
    </MemoryRouter>,
  )
const row = (patch) => ({ supplier_id: "s", odoo_supplier_id: 77, no_orders: false, late: 0, damaged: 0, short: 0, ...patch })

describe("SupplierHistoryLine", () => {
  it("counts the problems and opens the list on their page", () => {
    show(row({ late: 2, damaged: 1 }))
    expect(screen.getByRole("link", { name: "2 late orders, 1 damaged item" })).toHaveAttribute(
      "href",
      "/purchasing/suppliers/77#problems",
    )
  })

  it("says No orders yet, with nothing to open", () => {
    show(row({ no_orders: true }))
    expect(screen.getByText("No orders yet")).toBeInTheDocument()
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })

  it("says why a typed name nobody linked has no orders", () => {
    show(row({ odoo_supplier_id: null, no_orders: true }))
    expect(screen.getByText("No orders yet: not linked to Odoo")).toBeInTheDocument()
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })

  it.each([
    ["a supplier with orders and no problems", row({})],
    ["a supplier the database says nothing of", undefined],
  ])("shows no line for %s", (_who, history) => {
    show(history)
    expect(screen.queryByTestId("past-problems")).not.toBeInTheDocument()
  })
})
