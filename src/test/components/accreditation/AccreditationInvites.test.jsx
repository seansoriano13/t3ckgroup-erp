/**
 * Managing invites (#1555): never opened, batch invite, resend and cancel. Who may do each, and what
 * cancelling stops, is covered by the policy tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"
import toast from "react-hot-toast"

import AccreditationsPage from "@/pages/purchasing/accreditations/index.jsx"
import AccreditationPage from "@/pages/purchasing/accreditations/[id].jsx"
import { stubRpc } from "@/test/msw/server"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { chooseOption, renderWithProviders, setupUser } from "@/test/support"

const auth = vi.hoisted(() => ({ user: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user, isAuthLoading: false }) }))

let calls
let access
let harbor
let resendAnswer

const seed = (company_name, extra = {}) => {
  const invite = db.seed("accreditation_invites", {
    company_name,
    email: "hello@harbor.test",
    created_by: auth.user.id,
    first_opened_at: null,
    cancelled_at: null,
    ...extra,
  })
  return db.seed("accreditations", { invite_id: invite.id, kind: "supplier", status: "draft", details: {} })
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(toast, "error")
  calls = []
  access = { invite: true, open: [1, 3], review: [1, 3] }
  resendAnswer = { ok: true }
  auth.user = makeEmployee({ name: "Pia Buyer", department: "OPERATIONS", accessRights: { purchasing: "full" } })
  harbor = seed("Harbor Trading")

  stubRpc("accreditation_my_access", () => access)
  stubRpc("accreditation_invite_token", () => "a".repeat(64))
  stubRpc("accreditation_invite_batch_candidates", () => [
    { odoo_supplier_id: 7, name: "Bay Hardware Corp" },
    { odoo_supplier_id: 8, name: "Cove Supplies" },
  ])
  stubRpc("accreditation_invite_batch", (args) => {
    calls.push(["batch", args])
    return { invited: 1, skipped: [] }
  })
  stubRpc("accreditation_invite_resend", (args) => {
    calls.push(["resend", args])
    return resendAnswer
  })
  stubRpc("accreditation_invite_cancel", (args) => {
    calls.push(["cancel", args])
    return { ok: true }
  })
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

describe("the list", () => {
  it("says when an invite was first opened, or that it never was", async () => {
    seed("Cove Supplies", { first_opened_at: "2027-01-05T02:00:00.000Z" })
    open()
    const never = (await screen.findByText("Harbor Trading")).closest("tr")
    expect(within(never).getByText("Never opened")).toBeInTheDocument()
    const opened = screen.getByText("Cove Supplies").closest("tr")
    expect(within(opened).getByText(/Jan 5/)).toBeInTheDocument()
  })

  it("puts a cancelled invite under Closed, marked Cancelled", async () => {
    seed("Old Address Co", { cancelled_at: "2027-01-06T02:00:00.000Z" })
    const user = setupUser()
    open()
    await screen.findByText("Harbor Trading")
    expect(screen.queryByText("Old Address Co")).not.toBeInTheDocument()
    await user.click(screen.getByRole("tab", { name: /Closed/ }))
    const row = (await screen.findByText("Old Address Co")).closest("tr")
    expect(within(row).getByText("Cancelled")).toBeInTheDocument()
  })
})

describe("the supplier link on the list", () => {
  it("copies a supplier's link again without opening the application", async () => {
    const user = setupUser()
    const write = vi.spyOn(navigator.clipboard, "writeText")
    open()
    await user.click(await screen.findByRole("button", { name: "Copy supplier link for Harbor Trading" }))
    await waitFor(() => expect(write).toHaveBeenCalledWith(`${window.location.origin}/accreditation#${"a".repeat(64)}`))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("is offered only to someone who may invite, and never for a cancelled invite", async () => {
    seed("Old Address Co", { cancelled_at: "2027-01-06T02:00:00.000Z" })
    const user = setupUser()
    const view = open()
    await screen.findByRole("button", { name: "Copy supplier link for Harbor Trading" })
    await user.click(screen.getByRole("tab", { name: /Closed/ }))
    await screen.findByText("Old Address Co")
    expect(screen.queryByRole("button", { name: /Copy supplier link/ })).not.toBeInTheDocument()
    view.unmount()
    access = { invite: false, open: [1, 2, 3], review: [2] }
    open()
    await screen.findByText("Harbor Trading")
    expect(screen.queryByRole("button", { name: /Copy supplier link/ })).not.toBeInTheDocument()
  })
})

describe("batch invite", () => {
  it("sends only the picked suppliers, each with its email and kind", async () => {
    const user = setupUser()
    open()
    await user.click(await screen.findByRole("button", { name: "Batch invite" }))
    const dialog = await screen.findByRole("dialog")
    const send = within(dialog).getByRole("button", { name: /^Invite/ })
    await user.click(await within(dialog).findByRole("checkbox", { name: "Cove Supplies" }))
    expect(send).toBeDisabled()
    await user.type(within(dialog).getByLabelText("Email for Cove Supplies"), "sales@cove.test")
    await chooseOption(user, within(dialog).getByRole("combobox", { name: "Kind for Cove Supplies" }), "Construction Supplier")
    await user.click(send)
    expect(await within(dialog).findByText(/1 invite made/)).toBeInTheDocument()
    expect(calls).toEqual([
      ["batch", { p_invites: [{ odoo_supplier_id: 8, email: "sales@cove.test", kind: "construction_supplier" }] }],
    ])
  })

  it("is not offered to someone who may not invite", async () => {
    access = { invite: false, open: [1, 2, 3], review: [2] }
    open()
    await screen.findByText("Harbor Trading")
    expect(screen.queryByRole("button", { name: "Batch invite" })).not.toBeInTheDocument()
  })
})

describe("resend and cancel on the record", () => {
  const record = async () => {
    const user = setupUser()
    open(`/purchasing/accreditations/${harbor.id}`)
    const dialog = await screen.findByRole("dialog")
    await user.click(await within(dialog).findByRole("button", { name: /Next move/ }))
    return user
  }

  it("queues the invite email again", async () => {
    const user = await record()
    await user.click(await screen.findByRole("button", { name: "Resend email" }))
    await waitFor(() => expect(calls).toEqual([["resend", { p_invite_id: harbor.invite_id }]]))
  })

  it("says so when an invite email is already waiting", async () => {
    resendAnswer = { ok: false, reason: "already_queued" }
    const user = await record()
    await user.click(await screen.findByRole("button", { name: "Resend email" }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("An invite email is already waiting to be sent"))
  })

  it("cancels only after a confirmation", async () => {
    const user = await record()
    await user.click(await screen.findByRole("button", { name: "Cancel invite" }))
    expect(calls).toEqual([])
    const confirm = await screen.findByRole("dialog", { name: "Cancel this invite?" })
    expect(confirm).not.toHaveTextContent("certificate")
    await user.click(within(confirm).getByRole("button", { name: "Cancel invite" }))
    await waitFor(() => expect(calls).toEqual([["cancel", { p_invite_id: harbor.invite_id }]]))
  })

  it("says cancelling an Approved application also removes Accredited and the certificate", async () => {
    db.internal.rowsOf("accreditations").find((row) => row.id === harbor.id).status = "approved"
    const user = setupUser()
    open(`/purchasing/accreditations/${harbor.id}`)
    const dialog = await screen.findByRole("dialog")
    await user.click(await within(dialog).findByRole("button", { name: /Next move|Your move/ }))
    await user.click(await screen.findByRole("button", { name: "Cancel invite" }))
    expect(await screen.findByRole("dialog", { name: "Cancel this invite?" })).toHaveTextContent(
      "It also removes Accredited and the certificate.",
    )
  })

  it("offers neither for a cancelled invite", async () => {
    harbor = seed("Old Address Co", { cancelled_at: "2027-01-06T02:00:00.000Z" })
    await record()
    expect(screen.getAllByText(/link no longer works/).length).toBeGreaterThan(0)
    expect(screen.queryByRole("button", { name: "Resend email" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Cancel invite" })).not.toBeInTheDocument()
  })
})
