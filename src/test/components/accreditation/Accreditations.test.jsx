/**
 * Purchasing > Accreditations (#1548): the list, inviting a supplier, and the record window. The
 * database rules (who reads, who opens which group) are covered by the policy tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"

import AccreditationsPage from "@/pages/purchasing/accreditations/index.jsx"
import AccreditationPage from "@/pages/purchasing/accreditations/[id].jsx"
import { stubRpc, stubEdgeFunction } from "@/test/msw/server"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { chooseOption, renderWithProviders, setupUser } from "@/test/support"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

let app
let calls
let access

beforeEach(() => {
  localStorage.clear()
  calls = []
  access = { invite: true, open: [1, 3], review: [1, 3] }
  const buyer = makeEmployee({ name: "Pia Buyer", department: "OPERATIONS", has_purchasing_flow: true })
  auth.user = buyer
  const invite = db.seed("accreditation_invites", {
    company_name: "Harbor Trading",
    email: "hello@harbor.test",
    odoo_supplier_id: 5,
    created_by: buyer.id,
  })
  app = db.seed("accreditations", { invite_id: invite.id, kind: "supplier", status: "submitted", details: { address: "1 Pier Road" } })
  for (const [group_no, label, fileName] of [
    [1, "Mayor's Permit", "permit.pdf"],
    [2, "Bank certificate", null],
  ]) {
    const type = db.seed("accreditation_document_types", { label, group_no, asked_of: ["supplier"] })
    const paper = db.seed("accreditation_papers", { accreditation_id: app.id, doc_type_id: type.id, label, group_no, required: true })
    if (fileName) {
      db.seed("accreditation_paper_files", {
        paper_id: paper.id,
        path: `${app.id}/${paper.id}.pdf`,
        file_name: fileName,
        mime_type: "application/pdf",
        size_bytes: 4,
        replaced_at: null,
        removed_at: null,
      })
    }
  }
  db.seed("accreditation_events", { accreditation_id: app.id, actor_kind: "supplier", action: "status", from_status: "draft", to_status: "submitted", created_at: "2027-01-20T02:00:00.000Z" })

  stubRpc("accreditation_my_access", () => access)
  stubRpc("accreditation_invite_token", () => "a".repeat(64))
  stubRpc("accreditation_invite_create", (args) => {
    calls.push(args)
    return { invite_id: "i2", accreditation_id: "a2", token: "c".repeat(64) }
  })
  stubEdgeFunction("odoo-supplier-search", () => ({ success: true, suppliers: [{ id: 42, name: "Bay Hardware Corp" }] }))
})

const open = (path = "/purchasing/accreditations") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/purchasing/accreditations" element={<AccreditationsPage />} />
        <Route path="/purchasing/accreditations/:id" element={<AccreditationPage />} />
      </Routes>
    </MemoryRouter>,
  )

describe("the Accreditations list", () => {
  it("shows each application with its kind and status", async () => {
    open()
    const row = (await screen.findByText("Harbor Trading")).closest("tr")
    expect(within(row).getByText("Supplier")).toBeInTheDocument()
    expect(within(row).getByText("Submitted")).toBeInTheDocument()
  })

  it("invites a supplier picked from Odoo and shows the private link to copy", async () => {
    const user = setupUser()
    open()
    await user.click(await screen.findByRole("button", { name: "Invite supplier" }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByRole("combobox", { name: "Company name" }), "Bay")
    const suggestion = await within(dialog).findByRole("button", { name: "Bay Hardware Corp" })
    await user.pointer({ keys: "[MouseLeft]", target: suggestion })
    await user.type(within(dialog).getByLabelText("Email"), "sales@bay.test")
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Kind" }), "Construction Supplier")
    await user.click(within(dialog).getByRole("button", { name: "Create invite" }))
    expect(await within(dialog).findByDisplayValue(`${window.location.origin}/accreditation#${"c".repeat(64)}`)).toBeInTheDocument()
    expect(calls).toEqual([{ p_kind: "construction_supplier", p_company_name: "Bay Hardware Corp", p_email: "sales@bay.test", p_odoo_supplier_id: 42 }])
  })

  it("does not offer Invite to someone who may not invite", async () => {
    access = { invite: false, open: [1, 2, 3], review: [2] }
    open()
    await screen.findByText("Harbor Trading")
    expect(screen.queryByRole("button", { name: "Invite supplier" })).not.toBeInTheDocument()
  })
})

describe("the accreditation record", () => {
  const record = async () => {
    open(`/purchasing/accreditations/${app.id}`)
    return screen.findByRole("dialog")
  }

  it("shows the papers by group, opening only the groups this person may open", async () => {
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    expect(within(permit).getByText("permit.pdf")).toBeInTheDocument()
    expect(within(permit).getByRole("button", { name: "Open" })).toBeInTheDocument()
    const bank = within(dialog).getByTestId("paper-Bank certificate")
    expect(within(bank).getByText("Hidden")).toHaveAttribute("title")
    expect(within(bank).queryByRole("button", { name: "Open" })).not.toBeInTheDocument()
  })

  it("shows the details, the history and the link to copy again", async () => {
    const dialog = await record()
    expect(await within(dialog).findByText("1 Pier Road")).toBeInTheDocument()
    expect(within(dialog).getByText(/Supplier · Draft to Submitted/)).toBeInTheDocument()
    // Narrower than a laptop, the move card sits behind its button, as on an IPAS.
    await setupUser().click(within(dialog).getByRole("button", { name: /Next move/ }))
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy supplier link" })).toBeEnabled())
  })
})
