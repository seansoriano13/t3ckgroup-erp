import { describe, expect, it, vi, beforeEach } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithProviders } from "@/test/support"

const mocks = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), cancel: vi.fn(), setCorrection: vi.fn() }))
vi.mock("@/services/ipasPaperCheckService", () => ({ ipasPaperCheckService: mocks }))

import IpasPaperChecks from "./IpasPaperChecks"

const ipas = { id: "i1", state: "open", entity: "T3ck Trading", lines: [{ name: "Water pump", quantity: 4 }, { name: "A note", quantity: 0 }] }
const answered = {
  id: "c1",
  version: 1,
  state: "sent",
  tries_used: 1,
  expires_at: "2099-01-01T00:00:00Z",
  facts: [{ key: "weight", expected: "250" }],
  answers: { weight: { id: "a1", result: "different", their_value: "260", correct_by: null, note: null } },
}

describe("IpasPaperChecks", () => {
  beforeEach(() => {
    mocks.list.mockReset().mockResolvedValue([])
    mocks.create.mockReset().mockResolvedValue({ token: "tok123" })
    mocks.cancel.mockReset().mockResolvedValue(null)
    mocks.setCorrection.mockReset().mockResolvedValue(null)
  })

  it("asks what the IPAS knows, takes a typed value and shows the link once", async () => {
    const user = userEvent.setup()
    renderWithProviders(<IpasPaperChecks ipas={ipas} canChange />)
    await user.click(await screen.findByRole("button", { name: "Ask the supplier to check the papers" }))
    expect(screen.getByLabelText("Our value: Product 1")).toHaveValue("Water pump")
    expect(screen.queryByText("Product 2")).not.toBeInTheDocument()
    await user.click(screen.getByRole("checkbox", { name: /Invoice number/ }))
    expect(screen.getByRole("button", { name: "Make the link" })).toBeDisabled()
    await user.type(screen.getByLabelText("Our value: Invoice number"), "INV-1")
    mocks.list.mockResolvedValue([{ ...answered, tries_used: 0, answers: {} }])
    await user.click(screen.getByRole("button", { name: "Make the link" }))
    expect(await screen.findByLabelText("Supplier's link")).toHaveValue(`${window.location.origin}/check-papers#tok123`)
    expect(mocks.create).toHaveBeenCalledWith("i1", [
      { key: "consignee_name", expected: "T3ck Trading" },
      { key: "product:1", expected: "Water pump" },
      { key: "quantity:1", expected: "4" },
      { key: "invoice_no", expected: "INV-1" },
    ])
  })

  it("shows both values side by side and saves who corrects it", async () => {
    const user = userEvent.setup()
    mocks.list.mockResolvedValue([answered])
    renderWithProviders(<IpasPaperChecks ipas={ipas} canChange />)
    expect(await screen.findByText("250")).toBeInTheDocument()
    expect(screen.getByText("260")).toBeInTheDocument()
    expect(screen.getByText("Different")).toBeInTheDocument()
    await user.type(screen.getByLabelText("Note: Total weight (kg)"), "Weigh again")
    await user.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(mocks.setCorrection).toHaveBeenCalledWith("a1", "", "Weigh again"))
  })

  it("offers nothing to change to someone who only looks", async () => {
    mocks.list.mockResolvedValue([answered])
    renderWithProviders(<IpasPaperChecks ipas={ipas} />)
    expect(await screen.findByText("260")).toBeInTheDocument()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
  })

  it("asks before cancelling the link", async () => {
    const user = userEvent.setup()
    mocks.list.mockResolvedValue([answered])
    renderWithProviders(<IpasPaperChecks ipas={ipas} canChange />)
    await user.click(await screen.findByRole("button", { name: "Cancel the link" }))
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"))
    const confirm = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Cancel the link")
    await user.click(confirm)
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith("c1"))
  })
})
