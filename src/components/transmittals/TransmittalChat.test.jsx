/**
 * The Transmittal Chat on screen, against the fake database: reading the thread,
 * who can be mentioned (only people who can open Transmittals), and posting.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"
import TransmittalChat from "./TransmittalChat"

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

let buyer, warehouse, slipId

beforeEach(() => {
  buyer = makeEmployee({ name: "Ben Cruz", accessRights: { purchasing: "full" } })
  warehouse = makeEmployee({ name: "Wes Tan" })
  makeEmployee({ name: "Sam Ong", department: "SALES" })
  db.seed("ipas_signer_lists", { list_key: "transmittal_warehouse", employee_id: warehouse.id })
  slipId = db.seed("transmittals", {
    number: "TG03-1",
    origin: "purchasing",
    priority: "high",
    entity: "T3ck Trading",
    prepared_by: buyer.id,
    state: "draft",
  }).id
  db.seed("transmittal_messages", {
    transmittal_id: slipId,
    author_id: warehouse.id,
    content: "Line 3 is missing",
    created_at: "2026-11-01T00:00:00Z",
  })
  authUser = { id: buyer.id, name: "Ben Cruz" }
  // Who can be mentioned is the database's call (transmittal_chat_people): the fake returns its answer.
  stubRpc("transmittal_chat_people", () =>
    [buyer, warehouse].map(({ id, name }) => ({ id, name, avatar_path: null })),
  )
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
    await screen.findByText("Line 3 is missing")
    await user.type(screen.getByLabelText("Message"), "@")
    // "Wes Tan" is on screen twice: his message's byline, then the mention list.
    await waitFor(() => expect(screen.getAllByText("Wes Tan")).toHaveLength(2))
    expect(screen.queryByText("Sam Ong")).not.toBeInTheDocument()
  })

  it("keeps the mention picked from the list when it posts", async () => {
    const user = setupUser()
    renderWithProviders(<TransmittalChat transmittalId={slipId} />)
    await screen.findByText("Line 3 is missing")
    const box = screen.getByLabelText("Message")
    await user.type(box, "@We")
    // "Wes Tan" is on screen twice now: his message's byline, then the mention list.
    await waitFor(() => expect(screen.getAllByText("Wes Tan")).toHaveLength(2))
    await user.click(screen.getAllByText("Wes Tan").at(-1))
    await user.type(box, "please check")
    await user.click(screen.getByRole("button", { name: /send/i }))
    await waitFor(() =>
      expect(db.rows("transmittal_messages").at(-1)).toMatchObject({
        transmittal_id: slipId,
        author_id: buyer.id,
        content: "@Wes Tan please check",
        metadata: { mentions: [{ id: warehouse.id, name: "Wes Tan" }] },
      }),
    )
  })

  it("puts the cursor in the box when a chat notification opened the slip", async () => {
    renderWithProviders(<TransmittalChat transmittalId={slipId} focusOnMount />)
    await screen.findByText("Line 3 is missing")
    await waitFor(() => expect(screen.getByLabelText("Message")).toHaveFocus())
  })

  it("leaves the cursor alone otherwise", async () => {
    renderWithProviders(<TransmittalChat transmittalId={slipId} />)
    await screen.findByText("Line 3 is missing")
    expect(screen.getByLabelText("Message")).not.toHaveFocus()
  })
})

describe("View only on the Transmittal chat (#1849)", () => {
  const watcher = () => ({ id: "watcher", name: "Wil Cho", accessRights: { purchasing: "view" } })

  it("reads the thread and offers no way to post", async () => {
    authUser = watcher()
    renderWithProviders(<TransmittalChat transmittalId={slipId} preparedById={buyer.id} />)
    expect(await screen.findByText("Line 3 is missing")).toBeInTheDocument()
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /send/i })).not.toBeInTheDocument()
  })

  it("lets a View only person post on a slip they prepared", async () => {
    authUser = watcher()
    renderWithProviders(<TransmittalChat transmittalId={slipId} preparedById="watcher" />)
    expect(await screen.findByLabelText("Message")).toBeInTheDocument()
  })

  it("lets a View only person on a Transmittal staff list post", async () => {
    authUser = { ...watcher(), isTransmittalStaff: true }
    renderWithProviders(<TransmittalChat transmittalId={slipId} preparedById={buyer.id} />)
    expect(await screen.findByLabelText("Message")).toBeInTheDocument()
  })
})
