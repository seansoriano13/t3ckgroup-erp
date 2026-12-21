/**
 * #1309: the New Purchase Request form marks Title, Product and Quantity as required, and keeps
 * the same caps as the database: a quantity above 9,999,999,999.99 cannot be sent and the field
 * says why; the product name and details stop at 200 and 2,000 characters.
 */
import { describe, expect, it } from "vitest"
import { fireEvent, screen } from "@testing-library/react"
import { renderWithProviders } from "@/test/support"
import NewPurchaseRequestDialog, { DETAILS_MAX, NAME_MAX } from "./NewPurchaseRequestDialog"

function setup() {
  renderWithProviders(<NewPurchaseRequestDialog open onOpenChange={() => {}} />)
  fireEvent.change(screen.getByPlaceholderText(/Printer toner/), { target: { value: "Toner" } })
  fireEvent.change(screen.getByPlaceholderText("What do you need?"), { target: { value: "Black toner" } })
  return screen.getByRole("spinbutton")
}

const send = () => screen.getByRole("button", { name: /Send to Purchasing/ })

describe("NewPurchaseRequestDialog limits", () => {
  it("puts the red asterisk on Title, Product and Quantity", () => {
    setup()
    for (const label of ["What is it for?", "Product", "Quantity"]) {
      expect(screen.getByText(label).closest("label").textContent).toBe(`${label}*`)
    }
  })

  it("refuses a quantity too big for the database and says why", () => {
    const qty = setup()
    expect(send()).toBeEnabled()
    fireEvent.change(qty, { target: { value: "99999999999" } })
    expect(screen.getByRole("alert")).toHaveTextContent("The quantity is too big.")
    expect(send()).toBeDisabled()
    fireEvent.change(qty, { target: { value: "9999999999.99" } })
    expect(screen.queryByRole("alert")).toBeNull()
    expect(send()).toBeEnabled()
  })

  it("refuses a quantity that would be stored as zero and says why (P6)", () => {
    const qty = setup()
    fireEvent.change(qty, { target: { value: "0.004" } })
    expect(screen.getByRole("alert")).toHaveTextContent("The quantity must be at least 0.01.")
    expect(send()).toBeDisabled()
    fireEvent.change(qty, { target: { value: "0.01" } })
    expect(screen.queryByRole("alert")).toBeNull()
    expect(send()).toBeEnabled()
  })

  it("caps the product name and details", () => {
    setup()
    expect(screen.getByPlaceholderText("What do you need?")).toHaveAttribute("maxlength", String(NAME_MAX))
    expect(screen.getByPlaceholderText("Brand, specs, a link")).toHaveAttribute("maxlength", String(DETAILS_MAX))
  })
})
