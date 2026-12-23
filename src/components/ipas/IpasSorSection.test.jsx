import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen } from "@testing-library/react"

import { renderWithProviders, setupUser } from "@/test/support"
import { stubRpc } from "@/test/msw/server"
import { db } from "@/test/db/store"
import IpasSorSection from "./IpasSorSection"

let authUser
vi.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const summary = (over = {}) => ({
  ipas_id: "ipas-1",
  number: "TGIPAS_052",
  po_number: "P05123",
  supplier: "Scorpe Technologies",
  purpose: "project",
  state: "open",
  status: "in_transit",
  status_reached_on: "2026-11-18",
  on_hold: false,
  direct_delivery: false,
  computation_status: "encoded",
  signoffs: {
    1: { prepared: true, approved: true },
    3: { prepared: true, approved: false },
    6: { prepared: false, approved: false },
    7: { received: false, noted: false, checked: false, approved: false },
  },
  ...over,
})

describe("IpasSorSection (#249)", () => {
  beforeEach(() => stubRpc("ipas_standing_for_sor", []))

  it("lists the summary: number, PO, supplier, state, IPAS Status, costing and sign-offs", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [summary()])
    renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    expect(await screen.findByText("TGIPAS_052")).toBeInTheDocument()
    expect(screen.getByText("P05123 · Scorpe Technologies · Project")).toBeInTheDocument()
    expect(screen.getByText("Open")).toBeInTheDocument()
    expect(screen.getByText("In Transit")).toBeInTheDocument()
    expect(screen.getByTestId("ipas-summary-status-day")).toHaveTextContent("Nov 18")
    expect(screen.queryByText(/Buyer track/)).not.toBeInTheDocument()
    expect(screen.getByText("Encoded")).toBeInTheDocument()
    expect(screen.getByText("Submitted, Approved")).toBeInTheDocument()
    expect(screen.getAllByText("Not started")).toHaveLength(2)
  })

  it("shows the Compliance Requirements line: each kind, done or open, and nothing when the IPAS does not ask (#1257)", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [
      summary({
        compliance: {
          needed: true,
          kinds: [
            { id: "r1", kind_id: "k1", label: "DENR", done_on: "2026-11-02" },
            { id: "r2", kind_id: "k2", label: "MARINA", done_on: null },
          ],
        },
      }),
      summary({ ipas_id: "ipas-2", number: "TGIPAS_053", compliance: null }),
    ])
    renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    const line = await screen.findByTestId("ipas-summary-compliance")
    expect(line).toHaveTextContent("Compliance Requirements")
    expect(screen.getByTestId("ipas-compliance-kind-done")).toHaveTextContent("DENR")
    expect(screen.getByTestId("ipas-compliance-kind-open")).toHaveTextContent("MARINA open")
    expect(screen.getAllByTestId("ipas-summary-compliance")).toHaveLength(1)
  })

  it("says only the day when a done kind is hovered: the note never reaches the SOR (#1257)", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [
      summary({ compliance: { needed: true, kinds: [{ id: "r1", kind_id: "k1", label: "DENR", done_on: "2020-11-02", note: "ECC no. 5" }] } }),
    ])
    const user = setupUser()
    renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    await user.hover(await screen.findByTestId("ipas-compliance-kind-done"))

    expect(await screen.findByText("Done Nov 2, 2020")).toBeInTheDocument()
    expect(screen.queryByText(/ECC no. 5/)).not.toBeInTheDocument()
  })

  it("renders nothing when no IPAS names the SOR", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [])
    const { container } = renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80))
    })
    expect(container).toBeEmptyDOMElement()
  })

  it("opens the full IPAS only for someone who can read every IPAS", async () => {
    stubRpc("ipas_summaries_for_sor", [summary()])

    authUser = { id: "emp-1" }
    const plain = renderWithProviders(<IpasSorSection opportunityId="sor-1" />)
    await screen.findByText("TGIPAS_052")
    expect(screen.queryByRole("button", { name: "Open IPAS" })).not.toBeInTheDocument()
    plain.unmount()

    for (const flags of [{ accessRights: { purchasing: "full" } }, { accessRights: { finance: "full" } }, { accessRights: { super_admin: "full" } }, { isIpasSigner: true }, { isIpasApprover: true }]) {
      authUser = { id: "emp-2", ...flags }
      const view = renderWithProviders(<IpasSorSection opportunityId="sor-1" />)
      expect(await screen.findByRole("button", { name: "Open IPAS" })).toBeInTheDocument()
      view.unmount()
    }
  })

  it("opens the IPAS in its own tab", async () => {
    authUser = { id: "emp-2", accessRights: { purchasing: "full" } }
    stubRpc("ipas_summaries_for_sor", [summary()])
    const open = vi.spyOn(window, "open").mockImplementation(() => null)
    renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    ;(await screen.findByRole("button", { name: "Open IPAS" })).click()

    expect(open).toHaveBeenCalledWith("/purchasing/ipas/ipas-1", "_blank", "noopener")
  })

  it("shows nothing of the money, whatever the function was handed", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [summary()])
    const { container } = renderWithProviders(<IpasSorSection opportunityId="sor-1" />)
    await screen.findByText("TGIPAS_052")

    // Sections 2 and 3 are named "Payments" and "Costs"; those are names, not figures.
    expect(container.textContent.replace("Section 2 · Payments", "")).not.toMatch(/₱|PHP|Landed|account|payment|charge/i)
  })

  it("shows the next thing, who owes it and a late mark per row (#265)", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [summary()])
    stubRpc("ipas_standing_for_sor", [
      {
        ipas_id: "ipas-1",
        source: "local",
        created_at: "2026-10-01T04:00:00Z",
        updated_at: "2026-10-01T04:00:00Z",
        costs_completed_at: null,
        proof_paid_on: null,
        shipped_out_on: null,
        onboard_on: null,
        arrived_in_ph_on: null,
        arrived_in_whs_on: null,
        import_clearance_on: null,
        delivered_on: null,
        actual_checking_stamped: false,
        actual_checking_at: null,
        slips: [],
        status: "in_transit",
        status_steps: [{ step: "in_transit", reached_on: "2026-10-01" }],
        received_state: "none",
        has_bill: false,
        direct_delivery: false,
      },
    ])
    renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    const line = await screen.findByTestId("ipas-next-thing")
    expect(line).toHaveTextContent("In Transit")
    expect(line).toHaveTextContent("Supplier, forwarder or port")
    expect(line).toHaveTextContent("days waiting")
  })

  it("marks a row late once it waits past its rule (#265)", async () => {
    authUser = { id: "emp-1" }
    stubRpc("ipas_summaries_for_sor", [summary()])
    db.seed("order_ageing_rules", { step: "in_transit", days: 10 })
    stubRpc("ipas_standing_for_sor", [
      {
        ipas_id: "ipas-1", source: "local", created_at: "2026-10-01T04:00:00Z", updated_at: "2026-10-01T04:00:00Z",
        costs_completed_at: null, proof_paid_on: null, shipped_out_on: null, onboard_on: null, arrived_in_ph_on: null,
        arrived_in_whs_on: null, import_clearance_on: null, delivered_on: null, actual_checking_stamped: false,
        actual_checking_at: null, slips: [],
        status: "in_transit", status_steps: [{ step: "in_transit", reached_on: "2026-10-01" }],
        received_state: "none", has_bill: false, direct_delivery: false,
      },
    ])
    renderWithProviders(<IpasSorSection opportunityId="sor-1" />)

    const line = await screen.findByTestId("ipas-next-thing")
    expect(line).toHaveTextContent("Late")
  })
})
