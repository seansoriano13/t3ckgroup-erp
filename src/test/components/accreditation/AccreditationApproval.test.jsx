/**
 * Supplier Accreditation, approval (#1550): the record window's approval card, the empty approver list,
 * the certificate, and the supplier's copy of it. The database rules are covered by the policy tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"

import AccreditationRecord from "@/components/accreditation/AccreditationRecord.jsx"
import SupplierApplication from "@/components/accreditation/SupplierApplication.jsx"
import { stubRpc } from "@/test/msw/server"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { renderWithProviders, setupUser } from "@/test/support"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

let app
let printed

beforeEach(() => {
  localStorage.clear()
  printed = []
  auth.user = makeEmployee({ name: "Ada Approver", department: "OPERATIONS" })
  const invite = db.seed("accreditation_invites", { company_name: "Harbor Trading", email: "hello@harbor.test" })
  app = db.seed("accreditations", { invite_id: invite.id, kind: "supplier", status: "for_approval", details: {} })
  stubRpc("accreditation_review_summary", () => [])
  stubRpc("accreditation_my_access", () => ({ invite: false, open: [], review: [] }))
  stubRpc("accreditation_has_approver", () => true)
  stubRpc("approval_for_record", () => null)
  vi.spyOn(window, "open").mockImplementation(() => ({
    document: { open() {}, close() {}, write: (html) => printed.push(html), images: [] },
    print: vi.fn(),
    close: vi.fn(),
  }))
})

const record = async ({ rail = true } = {}) => {
  renderWithProviders(
    <MemoryRouter>
      <AccreditationRecord id={app.id} onClose={() => {}} />
    </MemoryRouter>,
  )
  const dialog = await screen.findByRole("dialog")
  await within(dialog).findByText("Harbor Trading", { selector: "h2" })
  // Narrower than a laptop, the move card sits behind its button, as on an IPAS.
  if (rail) await setupUser().click(within(dialog).getByRole("button", { name: /Next move|Your move/ }))
  return dialog
}

describe("an application waiting for approval", () => {
  it("says so when nobody is set to approve", async () => {
    stubRpc("accreditation_has_approver", () => false)
    await record()
    expect(await screen.findByText(/No approver is set/)).toBeInTheDocument()
  })

  it("lets the approver asked approve it", async () => {
    let sent
    stubRpc("approval_for_record", () => ({
      state: "waiting",
      current_step: 1,
      can_answer: true,
      steps: [{ key: "approve", word: "Approve", position: 1, answers: ["approved", "declined"] }],
      answers: [],
    }))
    stubRpc("approval_answer", (args) => {
      sent = args
      return {}
    })
    const dialog = await record({ rail: false })
    await setupUser().click(await within(dialog).findByRole("button", { name: "Approve" }))
    await waitFor(() => expect(sent).toMatchObject({ p_type: "accreditation", p_record: app.id, p_step: "approve", p_answer: "approved" }))
  })
})

describe("the certificate", () => {
  it("prints from an Approved record", async () => {
    Object.assign(db.internal.rowsOf("accreditations")[0], {
      status: "approved",
      certificate_number: "SA-2027-0001",
      approved_on: "2027-01-31",
      valid_until: "2028-01-31",
    })
    await record()
    await setupUser().click(await screen.findByRole("button", { name: "Print certificate" }))
    await waitFor(() => expect(printed.join("")).toContain("SA-2027-0001"))
    expect(printed.join("")).toContain("Harbor Trading")
  })

  it("prints from the supplier's link", async () => {
    stubRpc("accreditation_supplier_open", () => ({
      ok: true, company_name: "Harbor Trading", kind: "supplier", status: "approved", can_edit: false, details: {}, bank: {}, papers: [],
    }))
    stubRpc("accreditation_supplier_certificate", () => ({
      ok: true, company_name: "Harbor Trading", kind: "supplier",
      certificate_number: "SA-2027-0002", approved_on: "2027-02-01", valid_until: "2027-06-30",
    }))
    renderWithProviders(<SupplierApplication token={"a".repeat(64)} />)
    await setupUser().click(await screen.findByRole("button", { name: "Print certificate" }))
    await waitFor(() => expect(printed.join("")).toContain("SA-2027-0002"))
  })
})
