import { describe, expect, it, vi, beforeEach } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithProviders } from "@/test/support"

const mocks = vi.hoisted(() => ({ open: vi.fn(), submit: vi.fn() }))
vi.mock("@/services/paperCheckSupplierService", () => ({ paperCheckSupplierService: mocks }))

import SupplierPaperCheck from "./SupplierPaperCheck"

const facts = (name = null, weight = null) => [
  { key: "product:1", label: "Product 1", result: name },
  { key: "weight", label: "Total weight (kg)", result: weight },
]
const view = { ok: true, company: "T3ck Trading", po_number: "P99001", tries_left: 3, facts: facts() }
const closed = () => Object.assign(new Error("This link is closed."), { reason: "closed" })

const fill = async (user) => {
  await user.type(await screen.findByLabelText("Product 1"), "Water pump")
  await user.type(screen.getByLabelText("Total weight (kg)"), "260")
}

describe("SupplierPaperCheck", () => {
  beforeEach(() => {
    mocks.open.mockReset().mockResolvedValue(view)
    mocks.submit.mockReset()
  })

  it("asks for every box before it can be sent", async () => {
    const user = userEvent.setup()
    renderWithProviders(<SupplierPaperCheck token="abc" />)
    expect(await screen.findByRole("heading", { name: "Check the papers for PO P99001" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()
    await fill(user)
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
  })

  it("marks what is different, locks what matched and counts the tries", async () => {
    const user = userEvent.setup()
    mocks.submit.mockResolvedValue({ ok: true, done: false, tries_left: 2, facts: facts("match", "different") })
    renderWithProviders(<SupplierPaperCheck token="abc" />)
    await fill(user)
    await user.click(screen.getByRole("button", { name: "Send" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("1 answer did not match")
    expect(screen.getByRole("alert")).toHaveTextContent("2 more times")
    expect(screen.getByLabelText("Product 1")).toHaveAttribute("readonly")
    expect(screen.getByLabelText("Total weight (kg)")).not.toHaveAttribute("readonly")
    expect(mocks.submit).toHaveBeenCalledWith("abc", { "product:1": "Water pump", weight: "260" })
  })

  it("says so when everything matches", async () => {
    const user = userEvent.setup()
    mocks.submit.mockResolvedValue({ ok: true, done: true, tries_left: 0, facts: facts("match", "match") })
    renderWithProviders(<SupplierPaperCheck token="abc" />)
    await fill(user)
    await user.click(screen.getByRole("button", { name: "Send" }))
    expect(await screen.findByRole("heading", { name: "Everything matches" })).toBeInTheDocument()
    expect(screen.queryByRole("form")).not.toBeInTheDocument()
  })

  it("shows the same quiet page for a closed link and for no token", async () => {
    mocks.open.mockRejectedValue(closed())
    const first = renderWithProviders(<SupplierPaperCheck token="abc" />)
    expect(await screen.findByText("This link is closed")).toBeInTheDocument()
    first.unmount()
    renderWithProviders(<SupplierPaperCheck token="" />)
    await waitFor(() => expect(screen.getByText("This link is closed")).toBeInTheDocument())
    expect(mocks.open).toHaveBeenCalledTimes(1)
  })
})
