/**
 * Purchasing > Accreditations (#1548): the list, inviting a supplier, and the record window. The
 * database rules (who reads, who opens which group) are covered by the policy tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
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
let summary
let access

beforeEach(() => {
  localStorage.clear()
  calls = []
  access = { invite: true, open: [1, 3], review: [1, 3] }
  const buyer = makeEmployee({ name: "Pia Buyer", department: "OPERATIONS", accessRights: { purchasing: "full" } })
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

  summary = () =>
    db.rows("accreditation_papers").map((paper) => {
      const file = db.rows("accreditation_paper_files").find((f) => f.paper_id === paper.id && !f.replaced_at)
      return { paper_id: paper.id, has_file: Boolean(file), verdict: file?.verdict ?? null }
    })
  stubRpc("accreditation_review_summary", () => summary())
  for (const name of ["set_verdict", "send_back", "reject", "set_expiry", "set_result", "staff_add_file"]) {
    stubRpc(`accreditation_${name}`, (args) => {
      calls.push([name, args])
      return null
    })
  }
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
    expect(within(dialog).getByText(/The link is queued to be emailed to sales@bay.test\. You can also copy it/)).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "Open application" })).toBeInTheDocument()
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
    await setupUser().hover(within(bank).getByText("Hidden"))
    expect(await screen.findByText("Only the roles set to open this group see its files.")).toBeInTheDocument()
    expect(within(bank).queryByRole("button", { name: "Open" })).not.toBeInTheDocument()
  })

  it("shows the note of each status move in the history", async () => {
    db.seed("accreditation_events", {
      accreditation_id: app.id, actor_kind: "staff", action: "status", from_status: "under_review", to_status: "rejected",
      note: "Not a registered business", created_at: "2027-01-22T02:00:00.000Z",
    })
    const dialog = await record()
    expect(await within(dialog).findByText("Not a registered business")).toBeInTheDocument()
  })

  it("lets Purchasing change the Odoo supplier with the supplier search", async () => {
    stubRpc("accreditation_set_odoo_supplier", (args) => {
      calls.push(["odoo", args])
      return { ok: true }
    })
    const user = setupUser()
    const dialog = await record()
    await within(dialog).findByTestId("paper-Mayor's Permit")
    await user.click(within(dialog).getByRole("button", { name: /Next move|Your move/ }))
    await user.click(await screen.findByRole("button", { name: "Change Odoo supplier" }))
    const ask = await screen.findByRole("dialog", { name: /Change Odoo supplier/ })
    await user.type(within(ask).getByRole("combobox", { name: "Odoo supplier" }), "Bay")
    await user.pointer({ keys: "[MouseLeft]", target: await within(ask).findByRole("button", { name: "Bay Hardware Corp" }) })
    await user.click(within(ask).getByRole("button", { name: "Save" }))
    await waitFor(() =>
      expect(calls).toEqual([["odoo", { p_invite_id: app.invite_id, p_odoo_supplier_id: 42, p_supplier_name: "Bay Hardware Corp" }]]),
    )
  })

  it("says why an application with every paper OK has not been sent, on a short mark", async () => {
    db.internal.rowsOf("accreditations")[0].status = "under_review"
    stubRpc("accreditation_review_summary", () =>
      db.rows("accreditation_papers").map((paper) => ({ paper_id: paper.id, has_file: true, verdict: "ok" })),
    )
    const user = setupUser()
    const dialog = await record()
    await within(dialog).findByTestId("paper-Mayor's Permit")
    await user.click(within(dialog).getByRole("button", { name: /Next move|Your move/ }))
    const mark = await screen.findByRole("button", { name: "Not sent yet" })
    expect(screen.queryByText(/Not sent for approval yet/)).not.toBeInTheDocument()
    await user.hover(mark)
    expect(await screen.findByText(/Not sent for approval yet/)).toBeInTheDocument()
  })

  it("shows the details, the history and the link to copy again", async () => {
    const dialog = await record()
    expect(await within(dialog).findByText("1 Pier Road")).toBeInTheDocument()
    expect(within(dialog).getByText(/Supplier · Draft to Submitted/)).toBeInTheDocument()
    // In the record itself, not behind the Next move button.
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Copy supplier link" })).toBeEnabled())
  })
})

describe("reviewing", () => {
  const record = async () => {
    open(`/purchasing/accreditations/${app.id}`)
    return screen.findByRole("dialog")
  }
  // db.rows() hands back copies; these change the stored row.
  const permitFile = () => db.internal.rowsOf("accreditation_paper_files")[0]
  const setStatus = (status) => (db.internal.rowsOf("accreditations")[0].status = status)

  it("offers Approve and Decline only on a group this person reviews", async () => {
    access = { invite: false, open: [1, 2, 3], review: [2] }
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    expect(within(permit).getByText("Not checked")).toBeInTheDocument()
    expect(within(permit).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument()
  })

  it("approves a paper, or declines it with remarks written under it", async () => {
    const user = setupUser()
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    await user.click(within(permit).getByRole("button", { name: "Approve" }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toEqual(["set_verdict", { p_file_id: permitFile().id, p_verdict: "ok", p_note: null }])

    await user.click(within(permit).getByRole("button", { name: "Decline" }))
    const ask = within(permit).getByRole("group", { name: "Decline Mayor's Permit" })
    const confirm = within(ask).getByRole("button", { name: "Decline paper" })
    expect(confirm).toBeDisabled()
    await user.type(within(ask).getByLabelText("Remarks"), "Expired copy")
    await user.click(confirm)
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1][1]).toEqual({ p_file_id: permitFile().id, p_verdict: "needs_fix", p_note: "Expired copy" })
  })

  it("says who reads the remarks on a Tax & Financial paper", async () => {
    access = { invite: false, open: [1, 2, 3], review: [1, 2, 3] }
    db.internal.rowsOf("accreditation_paper_files").push({
      ...permitFile(), id: "bank-file", paper_id: db.internal.rowsOf("accreditation_papers")[1].id, file_name: "bank.pdf",
    })
    const user = setupUser()
    const dialog = await record()
    const bank = await within(dialog).findByTestId("paper-Bank certificate")
    await user.click(await within(bank).findByRole("button", { name: "Decline" }))
    expect(within(bank).getByText("Purchasing and the supplier can read these remarks.")).toBeInTheDocument()
  })

  it("closes the remarks on Escape, not the record window, and fills them from a preset", async () => {
    const user = setupUser()
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    await user.click(await within(permit).findByRole("button", { name: "Decline" }))
    await user.click(within(permit).getByRole("button", { name: /The scan is blurry/ }))
    expect(within(permit).getByLabelText("Remarks")).toHaveValue("The scan is blurry.")
    await user.type(within(permit).getByLabelText("Remarks"), "{Escape}")
    expect(within(permit).queryByLabelText("Remarks")).not.toBeInTheDocument()
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(calls).toEqual([])
  })

  it("lets an answered paper be answered again through Change", async () => {
    Object.assign(permitFile(), { verdict: "ok", verdict_at: "2027-01-21T02:00:00.000Z" })
    setStatus("under_review")
    const user = setupUser()
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    expect(await within(permit).findByText("Approved", { selector: "span.rounded-full" })).toBeInTheDocument()
    expect(within(permit).queryByRole("button", { name: "Decline" })).not.toBeInTheDocument()
    await user.click(within(permit).getByRole("button", { name: "Change" }))
    expect(within(permit).getByRole("button", { name: "Decline" })).toBeInTheDocument()
  })

  it("shows the verdict, its note and who gave it", async () => {
    const reviewer = makeEmployee({ name: "Fina Books", department: "OPERATIONS" })
    Object.assign(permitFile(), { verdict: "needs_fix", verdict_note: "Wrong year", verdict_by: reviewer.id, verdict_at: "2027-01-21T02:00:00.000Z" })
    setStatus("under_review")
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    expect(within(permit).getByText("Declined", { selector: "span.rounded-full" })).toBeInTheDocument()
    expect(within(permit).getByText(/Wrong year/)).toBeInTheDocument()
    expect(within(permit).getByText(/Fina Books/)).toBeInTheDocument()
  })

  it("sends back and rejects with a reason", async () => {
    setStatus("under_review")
    permitFile().verdict = "needs_fix"
    const user = setupUser()
    const dialog = await record()
    await within(dialog).findByTestId("paper-Mayor's Permit")
    await user.click(within(dialog).getByRole("button", { name: /Next move|Your move/ }))
    await user.click(await screen.findByRole("button", { name: "Send back to supplier" }))
    await user.click(within(await screen.findByRole("dialog", { name: "Send back to the supplier?" })).getByRole("button", { name: "Send back" }))
    await waitFor(() => expect(calls[0]).toEqual(["send_back", { p_id: app.id }]))

    await user.click(screen.getByRole("button", { name: "Reject application" }))
    const ask = await screen.findByRole("dialog", { name: "Reject this application?" })
    await user.type(within(ask).getByLabelText("Reason"), "Not registered")
    await user.click(within(ask).getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(calls[1]).toEqual(["reject", { p_id: app.id, p_reason: "Not registered" }]))
  })

  it("lets the reviewer correct a paper's expiry date", async () => {
    db.internal.rowsOf("accreditation_papers")[0].expires = true
    const dialog = await record()
    const permit = await within(dialog).findByTestId("paper-Mayor's Permit")
    const date = await within(permit).findByLabelText("Expiry date")
    fireEvent.change(date, { target: { value: "2028-03-31" } })
    fireEvent.blur(date)
    await waitFor(() => expect(calls[0]).toEqual(["set_expiry", { p_file_id: permitFile().id, p_expiry_date: "2028-03-31" }]))
  })

  it("uploads the CRIF check and records its result", async () => {
    const type = db.seed("accreditation_document_types", { label: "CRIF check", group_no: 3, asked_of: ["supplier"] })
    const paper = db.seed("accreditation_papers", {
      accreditation_id: app.id, doc_type_id: type.id, label: "CRIF check", group_no: 3, required: false, staff_only: true, has_result: true,
    })
    const user = setupUser()
    const dialog = await record()
    const crif = await within(dialog).findByTestId("paper-CRIF check")
    expect(within(crif).getByText("No result")).toBeInTheDocument()
    await chooseOption(user, within(crif).getByRole("combobox", { name: "CRIF check result" }), "Flag")
    await waitFor(() => expect(calls[0]).toEqual(["set_result", { p_paper_id: paper.id, p_result: "flag" }]))
    fireEvent.change(crif.querySelector('input[type="file"]'), {
      target: { files: [new File(["%PDF"], "crif.pdf", { type: "application/pdf" })] },
    })
    await waitFor(() => expect(calls[1]?.[0]).toBe("staff_add_file"))
    expect(calls[1][1]).toMatchObject({ p_paper_id: paper.id, p_file_name: "crif.pdf" })
    expect(calls[1][1].p_path.startsWith(`${app.id}/`)).toBe(true)
  })
})

describe("a Returned application nobody answers (#1553)", () => {
  const returnedDaysAgo = (days) =>
    Object.assign(db.internal.rowsOf("accreditations")[0], {
      status: "returned",
      returned_at: new Date(Date.now() - days * 86400000).toISOString(),
    })
  const FLAG = "No reply for 60 days"
  const listRow = async () => (await screen.findByText("Harbor Trading")).closest("tr")

  it("is flagged to a reviewer in the list and the record", async () => {
    returnedDaysAgo(60)
    open()
    expect(await within(await listRow()).findByText(FLAG)).toBeInTheDocument()
  })

  it("is flagged in the record window", async () => {
    returnedDaysAgo(75)
    open(`/purchasing/accreditations/${app.id}`)
    expect(await within(await screen.findByRole("dialog")).findByText(FLAG)).toBeInTheDocument()
  })

  it("is not flagged before 60 days", async () => {
    returnedDaysAgo(59)
    open(`/purchasing/accreditations/${app.id}`)
    const dialog = await screen.findByRole("dialog")
    await within(dialog).findByTestId("paper-Mayor's Permit")
    expect(screen.queryByText(FLAG)).not.toBeInTheDocument()
  })

  it("is not flagged to someone who reviews nothing", async () => {
    access = { invite: false, open: [1, 2, 3], review: [] }
    returnedDaysAgo(90)
    open()
    expect(within(await listRow()).queryByText(FLAG)).not.toBeInTheDocument()
  })
})

describe("a file removed by the cleanup job (#1556)", () => {
  it("shows the paper's file as removed, with nothing to open", async () => {
    db.internal.rowsOf("accreditations")[0].status = "rejected"
    db.internal.rowsOf("accreditation_paper_files")[0].removed_at = "2028-01-21T19:30:00.000Z"
    open(`/purchasing/accreditations/${app.id}`)
    const permit = await within(await screen.findByRole("dialog")).findByTestId("paper-Mayor's Permit")
    expect(within(permit).getByText(/File removed/)).toBeInTheDocument()
    expect(within(permit).queryByRole("button", { name: "Open" })).not.toBeInTheDocument()
    expect(within(permit).queryByText("permit.pdf")).not.toBeInTheDocument()
  })
})
