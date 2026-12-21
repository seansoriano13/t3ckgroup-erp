/**
 * #1309: the New Purchase Request form marks Title, Product and Quantity as required, and keeps
 * the same caps as the database: a quantity above 9,999,999,999.99 cannot be sent and the field
 * says why; the product name and details stop at 200 and 2,000 characters.
 */
import { describe, expect, it } from "vitest"
import { fireEvent, screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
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

describe("NewPurchaseRequestDialog type", () => {
  it("asks for no type while only one can be picked", async () => {
    db.seed("purchase_request_types", [
      { key: "project", label: "Project", sort: 10, active: true },
      { key: "direct", label: "Direct", sort: 20, active: true },
    ])
    setup()
    await screen.findByPlaceholderText("What do you need?")
    expect(screen.queryByText("Type")).not.toBeInTheDocument()
  })

  it("offers the types that are on, never Project, and sends the one picked", async () => {
    const [, direct, office] = db.seed("purchase_request_types", [
      { key: "project", label: "Project", sort: 10, active: true },
      { key: "direct", label: "Direct", sort: 20, active: true },
      { key: null, label: "Office supplies", sort: 30, active: true },
      { key: null, label: "Repairs", sort: 40, active: false },
    ])
    let sent
    stubRpc("purchase_request_open", (args) => {
      sent = args
      return "r1"
    })
    setup()
    const user = setupUser()

    const picker = await screen.findByRole("combobox", { name: "Type" })
    expect(picker).toHaveTextContent("Direct")
    await user.click(picker)
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent)
    expect(options).toEqual(["Direct", "Office supplies"])
    await user.click(screen.getByRole("option", { name: "Office supplies" }))
    await user.click(send())

    await waitFor(() => expect(sent?.p_type_id).toBe(office.id))
    expect(direct.id).not.toBe(office.id)
  })
})
