/**
 * The Transmittal Chat on screen, against the fake database: reading the thread,
 * who can be mentioned (only people who can open Transmittals), and posting.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import TransmittalChat from "./TransmittalChat"

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

let buyer, warehouse, sales, slipId

beforeEach(() => {
  buyer = makeEmployee({ name: "Ben Cruz", has_purchasing_flow: true })
  warehouse = makeEmployee({ name: "Wes Tan" })
  sales = makeEmployee({ name: "Sam Ong", department: "SALES" })
  db.seed("ipas_signer_lists", { list_key: "transmittal_warehouse", employee_id: warehouse.id })
  slipId = db.seed("transmittals", { number: "TG03-1" }).id
  db.seed("transmittal_messages", {
    transmittal_id: slipId,
    author_id: warehouse.id,
    content: "Line 3 is missing",
    created_at: "2026-11-01T00:00:00Z",
  })
  authUser = { id: buyer.id, name: "Ben Cruz" }
})

describe("the Transmittal chat", () => {
  it("shows the thread", async () => {
    renderWithProviders(<TransmittalChat transmittalId={slipId} />)
    expect(await screen.findByText("Line 3 is missing")).toBeInTheDocument()
    expect(screen.getByText("Wes Tan")).toBeInTheDocument()
  })

  it("posts a message", async () => {
    const user = setupUser()
    renderWithProviders(<TransmittalChat transmittalId={slipId} />)
    await user.type(await screen.findByLabelText("Message"), "On it")
    await user.click(screen.getByRole("button", { name: /send/i }))
    await waitFor(() =>
      expect(db.rows("transmittal_messages").some((m) => m.content === "On it" && m.author_id === buyer.id)).toBe(true),
    )
  })

  it("offers only people who can open Transmittals when mentioning", async () => {
    const user = setupUser()
    renderWithProviders(<TransmittalChat transmittalId={slipId} />)
    await user.type(await screen.findByLabelText("Message"), "@")
    expect(await screen.findByText("Wes Tan")).toBeInTheDocument()
    expect(screen.queryByText("Sam Ong")).not.toBeInTheDocument()
  })
})
