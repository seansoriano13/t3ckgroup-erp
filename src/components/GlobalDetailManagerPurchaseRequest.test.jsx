/**
 * Issue #309 — a Purchase Request opens as a modal from GlobalDetailManager.
 * #2021 (ADR 0068): over another record it replaces it, with a way Back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, act } from "@testing-library/react"
import { renderWithProviders, setupUser } from "@/test/support"
import { stubRpc } from "@/test/msw/server"
import { MemoryRouter, useLocation } from "react-router"
import GlobalDetailManager from "./GlobalDetailManager"
import RecordTrail from "./record/RecordTrail"

vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Ana" } }) }))
vi.mock("./purchase-request/PurchaseRequestView", () => ({
  default: ({ requestId }) => <div data-testid="pr-view">view of {requestId}</div>,
}))
vi.mock("./sor/OpportunityDetailsModal", async () => {
  const { RecordOnScreen } = await import("./record/recordBack")
  return {
    default: () => (
      <div data-testid="sor-modal">
        <RecordOnScreen name="SOR-1" />
        SOR open
      </div>
    ),
  }
})
vi.mock("../services/opportunityService", () => ({
  opportunityService: {
    getOpportunityForModal: vi.fn(async () => ({
      accessLevel: "full",
      opportunity: { id: "11111111-1111-4111-8111-111111111111" },
    })),
  },
}))

const Where = () => {
  const l = useLocation()
  return <div data-testid="where">{l.pathname + l.search}</div>
}

const open = (id, type) =>
  act(() => {
    window.dispatchEvent(new CustomEvent("OPEN_ENTITY_DETAILS", { detail: { id, type } }))
  })

beforeEach(() => {
  stubRpc("purchase_request_queue", () => [
    { id: "22222222-2222-4222-8222-222222222222", opportunity_id: "o-1", project_title: "Acme CCTV Rollout", client_name: "Acme Corp", opportunity_no: "SOR-1" },
  ])
})

describe("PURCHASE_REQUEST in GlobalDetailManager", () => {
  it("opens the shared request view as a modal", async () => {
    renderWithProviders(<MemoryRouter><GlobalDetailManager /></MemoryRouter>)
    open("22222222-2222-4222-8222-222222222222", "PURCHASE_REQUEST")

    expect(await screen.findByTestId("pr-view")).toHaveTextContent("view of 22222222-2222-4222-8222-222222222222")
    expect(await screen.findByText("Acme CCTV Rollout")).toBeInTheDocument()
  })

  it("closing it leaves nothing open", async () => {
    const user = setupUser()
    renderWithProviders(<MemoryRouter><GlobalDetailManager /></MemoryRouter>)
    open("22222222-2222-4222-8222-222222222222", "PURCHASE_REQUEST")
    await screen.findByTestId("pr-view")

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByTestId("pr-view")).not.toBeInTheDocument())
  })

  it("closing it refreshes the Purchasing Dashboard it may have been opened from (P8)", async () => {
    const user = setupUser()
    const { client } = renderWithProviders(<MemoryRouter><GlobalDetailManager /></MemoryRouter>)
    client.setQueryData(["purchasing-dashboard", "rows"], [])
    client.setQueryData(["order-monitoring", "list"], [])
    open("22222222-2222-4222-8222-222222222222", "PURCHASE_REQUEST")
    await screen.findByTestId("pr-view")

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByTestId("pr-view")).not.toBeInTheDocument())
    expect(client.getQueryState(["purchasing-dashboard", "rows"]).isInvalidated).toBe(true)
    expect(client.getQueryState(["order-monitoring", "list"]).isInvalidated).toBe(true)
  })

  it("opens from the address and keeps the tab in it (#1019)", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/anywhere?open=pr:22222222-2222-4222-8222-222222222222&view=chat"]}>
        <GlobalDetailManager />
        <Where />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId("pr-view")).toHaveTextContent("view of 22222222-2222-4222-8222-222222222222")
  })

  it("writes ?open=pr:<id> when opened from the app, with the tab a notification names", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/anywhere"]}>
        <GlobalDetailManager />
        <Where />
      </MemoryRouter>,
    )
    act(() => {
      window.dispatchEvent(new CustomEvent("OPEN_ENTITY_DETAILS", { detail: { id: "22222222-2222-4222-8222-222222222222", type: "PURCHASE_REQUEST", tab: "chat" } }))
    })
    await screen.findByTestId("pr-view")
    expect(screen.getByTestId("where")).toHaveTextContent("/anywhere?open=pr%3A22222222-2222-4222-8222-222222222222&view=chat")
  })

  it("rewrites the old ?request= shape to ?open=pr:", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/purchasing?request=22222222-2222-4222-8222-222222222222&keep=1"]}>
        <GlobalDetailManager />
        <Where />
      </MemoryRouter>,
    )
    act(() => {
      window.dispatchEvent(
        new CustomEvent("OPEN_ENTITY_DETAILS", { detail: { id: "22222222-2222-4222-8222-222222222222", type: "PURCHASE_REQUEST", replace: true, dropParams: ["request"] } }),
      )
    })
    await screen.findByTestId("pr-view")
    const where = screen.getByTestId("where").textContent
    expect(where).toContain("open=pr%3A22222222-2222-4222-8222-222222222222")
    expect(where).toContain("keep=1")
    expect(where).not.toContain("request=")
  })

  const openOverSor = async () => {
    const user = setupUser()
    renderWithProviders(
      <MemoryRouter initialEntries={["/sors"]}>
        <GlobalDetailManager />
        <RecordTrail />
        <Where />
      </MemoryRouter>,
    )
    open("11111111-1111-4111-8111-111111111111", "OPPORTUNITY")
    await screen.findByTestId("sor-modal")
    const sorAddress = screen.getByTestId("where").textContent
    open("22222222-2222-4222-8222-222222222222", "PURCHASE_REQUEST")
    await screen.findByTestId("pr-view")
    return { user, sorAddress }
  }

  it("replaces an open SOR, and Back returns to it", async () => {
    const { user, sorAddress } = await openOverSor()
    expect(screen.queryByTestId("sor-modal")).not.toBeInTheDocument()

    await user.click(await screen.findByRole("button", { name: "Back to SOR-1" }))
    expect(await screen.findByTestId("sor-modal")).toBeInTheDocument()
    expect(screen.queryByTestId("pr-view")).not.toBeInTheDocument()
    expect(screen.getByTestId("where")).toHaveTextContent(sorAddress)
  })

  it("closing the request that replaced an SOR returns to the page, not to the SOR", async () => {
    const { user } = await openOverSor()

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByTestId("pr-view")).not.toBeInTheDocument())
    expect(screen.getByTestId("where").textContent).toBe("/sors")
    expect(screen.queryByTestId("sor-modal")).not.toBeInTheDocument()
  })
})
