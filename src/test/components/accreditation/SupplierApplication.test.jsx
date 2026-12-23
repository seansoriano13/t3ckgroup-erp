/**
 * The supplier page (#1548): a logged-out company opens its private link, sees the papers in three
 * groups, sends files within the limits and submits. The database functions are stubbed; the policy
 * tests cover them.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"

import SupplierApplication from "@/components/accreditation/SupplierApplication.jsx"
import { stubEdgeFunction, stubRpc } from "@/test/msw/server"
import { storageObjects } from "@/test/msw/storage"
import { renderWithProviders, setupUser } from "@/test/support"

const TOKEN = "a".repeat(64)
let view
let calls

const paper = (id, label, group_no, over = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  label,
  group_no,
  required: true,
  expires: false,
  can_edit: true,
  can_open: true,
  file: null,
  ...over,
})

beforeEach(() => {
  calls = []
  view = {
    ok: true,
    company_name: "Harbor Trading",
    kind: "supplier",
    status: "draft",
    can_edit: true,
    details: { address: "1 Pier Road" },
    bank: {},
    account_number_masked: null,
    papers: [
      paper(1, "DTI or SEC registration", 1),
      paper(2, "Mayor's Permit", 1, { expires: true }),
      paper(3, "Bank certificate", 2, { can_open: false }),
      paper(4, "List of major clients", 3, { required: false }),
    ],
  }
  stubRpc("accreditation_supplier_open", (args) => (args.p_token === TOKEN ? view : { ok: false, reason: "not_found" }))
  for (const name of ["save", "add_file", "set_expiry", "submit"]) {
    stubRpc(`accreditation_supplier_${name}`, (args) => {
      calls.push([name, args])
      return { ok: true }
    })
  }
  stubEdgeFunction("accreditation-files", (body) => {
    calls.push(["ticket", body])
    return { ok: true, path: "app-1/file.pdf", uploadToken: "signed" }
  })
})

const open = async (token = TOKEN) => {
  renderWithProviders(<SupplierApplication token={token} />)
  await screen.findByRole("heading", { name: "Harbor Trading" })
}
const row = (label) => screen.getByTestId(`paper-${label}`)
const pick = (label, file) => fireEvent.change(row(label).querySelector('input[type="file"]'), { target: { files: [file] } })
const pdf = (name = "permit.pdf", size = 4) => new File([new Uint8Array(size)], name, { type: "application/pdf" })

describe("the supplier page", () => {
  it("lists the papers in three groups with the optional ones marked", async () => {
    await open()
    expect(screen.getByRole("heading", { name: "Legal & Business Registration" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Tax & Financial Documents" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Company Profile, Capabilities & Compliance" })).toBeInTheDocument()
    expect(within(row("Mayor's Permit")).queryByText("Optional")).not.toBeInTheDocument()
    expect(within(row("List of major clients")).getByText("Optional")).toBeInTheDocument()
  })

  it("shows what was saved when the link is opened again", async () => {
    view.papers[1].file = { name: "permit.pdf", size: 4, expiry_date: "2027-12-31" }
    await open()
    expect(screen.getByLabelText("Address")).toHaveValue("1 Pier Road")
    expect(within(row("Mayor's Permit")).getByText("permit.pdf")).toBeInTheDocument()
    expect(within(row("Mayor's Permit")).getByLabelText("Expiry date")).toHaveValue("2027-12-31")
  })

  it("says a wrong or missing link does not work", async () => {
    renderWithProviders(<SupplierApplication token={"b".repeat(64)} />)
    expect(await screen.findByText("This link does not work")).toBeInTheDocument()
  })

  it("says so without asking the server when there is no token", () => {
    renderWithProviders(<SupplierApplication token="" />)
    expect(screen.getByText("This link does not work")).toBeInTheDocument()
  })

  it("refuses a file that is not PDF, JPG or PNG, and one over 10 MB, and says why", async () => {
    await open()
    pick("Mayor's Permit", new File(["x"], "photo.heic", { type: "image/heic" }))
    expect(await screen.findByText(/photo.heic is not a PDF, JPG or PNG/)).toBeInTheDocument()
    pick("Mayor's Permit", pdf("big.pdf", 10 * 1024 * 1024 + 1))
    expect(await screen.findByText(/big.pdf is over 10 MB/)).toBeInTheDocument()
    expect(calls).toEqual([])
  })

  it("uploads a paper through a signed link and records it", async () => {
    await open()
    pick("Mayor's Permit", pdf())
    await waitFor(() => expect(calls.map(([name]) => name)).toEqual(["ticket", "add_file"]))
    expect(calls[0][1]).toMatchObject({ token: TOKEN, action: "upload", mimeType: "application/pdf", sizeBytes: 4 })
    expect(calls[1][1]).toMatchObject({ p_token: TOKEN, p_path: "app-1/file.pdf", p_file_name: "permit.pdf" })
    expect(storageObjects.has("accreditation-papers/app-1/file.pdf")).toBe(true)
  })

  it("saves the company details", async () => {
    const user = setupUser()
    await open()
    await user.type(screen.getByLabelText("Registered name"), "Harbor Inc")
    await user.click(screen.getByRole("button", { name: "Save details" }))
    await waitFor(() => expect(calls[0]?.[0]).toBe("save"))
    expect(calls[0][1].p_details).toMatchObject({ registered_name: "Harbor Inc", address: "1 Pier Road" })
  })

  const savedBank = (end) => {
    view.bank = { bank_name: "Fixture Bank", account_name: "Harbor Trading" }
    view.account_number_masked = `•••• ${end}`
  }

  it("shows saved bank details locked, and never sends the masked account number back", async () => {
    savedBank("3456")
    const user = setupUser()
    await open()
    expect(screen.getByText("•••• 3456")).toBeInTheDocument()
    expect(screen.queryByLabelText("Account number")).not.toBeInTheDocument()
    expect(fireEvent.copy(screen.getByText("•••• 3456"))).toBe(false)
    await user.click(screen.getByRole("button", { name: "Save details" }))
    await waitFor(() => expect(calls[0]?.[0]).toBe("save"))
    expect(calls[0][1].p_details).toMatchObject({ bank_name: "Fixture Bank" })
    expect(calls[0][1].p_details).not.toHaveProperty("account_number")
  })

  it("opens the bank details on Change, keeps an account number left blank, and locks again once saved", async () => {
    savedBank("3456")
    const user = setupUser()
    await open()
    await user.click(screen.getByRole("button", { name: "Change" }))
    expect(screen.getByLabelText("Account number")).toHaveValue("")
    expect(screen.getByLabelText("Account number")).toHaveAttribute("placeholder", expect.stringContaining("•••• 3456"))
    await user.type(screen.getByLabelText("Bank name"), " Two")
    await user.click(screen.getByRole("button", { name: "Save details" }))
    await waitFor(() => expect(screen.queryByLabelText("Account number")).not.toBeInTheDocument())
    expect(calls[0][1].p_details.bank_name).toBe("Fixture Bank Two")
    expect(calls[0][1].p_details).not.toHaveProperty("account_number")
  })

  it("drops the typed account number once it is saved, also when submitting is refused", async () => {
    stubRpc("accreditation_supplier_save", (args) => {
      calls.push(["save", args])
      savedBank("1111")
      return { ok: true }
    })
    stubRpc("accreditation_supplier_submit", () => ({ ok: false, reason: "missing", missing: ["Bank certificate"] }))
    const user = setupUser()
    await open()
    await user.type(screen.getByLabelText("Account number"), "000-1111")
    await user.click(screen.getByRole("button", { name: "Submit application" }))
    expect(await screen.findByText("•••• 1111")).toBeInTheDocument()
    expect(calls[0][1].p_details.account_number).toBe("000-1111")
    await user.click(screen.getByRole("button", { name: "Change" }))
    expect(screen.getByLabelText("Account number")).toHaveValue("")
  })

  it("tags a paper once its file is in, and counts the required ones", async () => {
    view.papers[1].file = { name: "permit.pdf", size: 4, uploaded_at: "2027-01-20T02:00:00Z", expiry_date: "2028-01-01" }
    await open()
    expect(within(row("Mayor's Permit")).getByText("File added")).toBeInTheDocument()
    expect(within(row("DTI or SEC registration")).queryByText("File added")).not.toBeInTheDocument()
    expect(within(row("DTI or SEC registration")).getByText("No file yet")).toBeInTheDocument()
    expect(screen.getByText("1 of 3 required papers added")).toBeInTheDocument()
  })

  it("lets a Tax & Financial paper be replaced but not opened", async () => {
    view.papers[2].file = { name: "bank.pdf", size: 2048, uploaded_at: "2027-01-20T02:00:00.000Z" }
    view.papers[1].file = { name: "permit.pdf", size: 4 }
    await open()
    const bank = within(row("Bank certificate"))
    expect(bank.getByText(/bank\.pdf · 2 KB · Jan 20, 2027/)).toBeInTheDocument()
    expect(bank.getByRole("button", { name: "Replace file" })).toBeInTheDocument()
    expect(bank.queryByRole("button", { name: "View" })).not.toBeInTheDocument()
    expect(within(row("Mayor's Permit")).getByRole("button", { name: "View" })).toBeInTheDocument()
  })

  it("names the missing papers when Submit is refused", async () => {
    stubRpc("accreditation_supplier_submit", () => ({ ok: false, reason: "missing", missing: ["Bank certificate"] }))
    const user = setupUser()
    await open()
    await user.click(screen.getByRole("button", { name: "Submit application" }))
    const alert = await screen.findByRole("alert")
    expect(within(alert).getByText("Bank certificate")).toBeInTheDocument()
    expect(within(row("Bank certificate")).getByText("Still missing")).toBeInTheDocument()
  })

  it("warns about a missing expiry date beside the paper and before Submit, without blocking", async () => {
    view.papers[1].file = { name: "permit.pdf", size: 4, uploaded_at: "2027-01-20T02:00:00Z", expiry_date: null }
    const user = setupUser()
    await open()
    expect(within(row("Mayor's Permit")).getByText(/Enter the expiry date of this file/)).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("Mayor's Permit")
    await user.click(screen.getByRole("button", { name: "Submit application" }))
    await waitFor(() => expect(calls.map(([name]) => name)).toContain("submit"))
  })

  it("says replacing a dated file means entering the date again", async () => {
    view.papers[1].file = { name: "permit.pdf", size: 4, uploaded_at: "2027-01-20T02:00:00Z", expiry_date: "2028-01-01" }
    await open()
    expect(within(row("Mayor's Permit")).getByText("If you replace the file, enter its expiry date again.")).toBeInTheDocument()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("is read-only once submitted", async () => {
    view = { ...view, status: "submitted", can_edit: false, papers: view.papers.map((p) => ({ ...p, can_edit: false })) }
    await open()
    expect(screen.getByText("Submitted", { selector: "span.rounded-full" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Submit application" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Save details" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Choose file" })).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument()
    expect(screen.getByText("1 Pier Road")).toBeInTheDocument()
  })
})

describe("a Returned or Rejected application", () => {
  const sent = (over) => ({ name: "old.pdf", size: 4, expiry_date: null, ...over })

  beforeEach(() => {
    view = {
      ...view,
      status: "returned",
      can_edit: false,
      papers: view.papers.map((p) => ({ ...p, can_edit: p.label === "Bank certificate", file: sent() })),
    }
    stubRpc("accreditation_supplier_review", () => ({
      ok: true,
      flagged: [{ paper_id: view.papers[2].id, note: "Too blurry to read" }],
      rejected_reason: null,
    }))
  })

  it("shows only the flagged papers with their notes", async () => {
    await open()
    expect(await screen.findByText("Too blurry to read")).toBeInTheDocument()
    expect(within(row("Bank certificate")).getByRole("button", { name: "Replace file" })).toBeInTheDocument()
    expect(screen.queryByTestId("paper-Mayor's Permit")).not.toBeInTheDocument()
    expect(screen.queryByTestId("paper-DTI or SEC registration")).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument()
  })

  it("sends the papers again without saving details", async () => {
    const user = setupUser()
    await open()
    await user.click(await screen.findByRole("button", { name: "Send again" }))
    await waitFor(() => expect(calls.map(([name]) => name)).toEqual(["submit"]))
  })

  it("shows why it was rejected", async () => {
    view = { ...view, status: "rejected", papers: view.papers.map((p) => ({ ...p, can_edit: false })) }
    stubRpc("accreditation_supplier_review", () => ({ ok: true, flagged: [], rejected_reason: "Not a registered business" }))
    await open()
    expect(await screen.findByText("Not a registered business")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument()
  })
})

describe("an Expired application", () => {
  const old = { name: "old.pdf", size: 4, expiry_date: "2026-01-05" }
  let flagged

  beforeEach(() => {
    view = {
      ...view,
      status: "expired",
      can_edit: false,
      papers: view.papers.map((p) => ({ ...p, can_edit: p.label === "Mayor's Permit", file: { ...old } })),
    }
    flagged = [{ paper_id: view.papers[1].id, sent: false }]
    stubRpc("accreditation_supplier_review", () => ({ ok: true, flagged, rejected_reason: null }))
  })

  it("asks only for the papers to renew, without the company details", async () => {
    await open()
    expect(await screen.findByText(/accreditation has expired/i)).toBeInTheDocument()
    expect(within(row("Mayor's Permit")).getByRole("button", { name: "Replace file" })).toBeInTheDocument()
    expect(screen.queryByTestId("paper-DTI or SEC registration")).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument()
    // The date of the expired file is not the supplier's to change.
    expect(within(row("Mayor's Permit")).getByLabelText("Expiry date")).toBeDisabled()
  })

  it("takes the new file's expiry date and sends for renewal without saving details", async () => {
    const user = setupUser()
    flagged[0].sent = true
    await open()
    expect(await within(row("Mayor's Permit")).findByLabelText("Expiry date")).toBeEnabled()
    await user.click(screen.getByRole("button", { name: "Send for renewal" }))
    await waitFor(() => expect(calls.map(([name]) => name)).toEqual(["submit"]))
  })

  it("lets the supplier ask for renewal when no paper needs sending", async () => {
    flagged = []
    view.papers = view.papers.map((p) => ({ ...p, can_edit: false }))
    await open()
    expect(await screen.findByRole("button", { name: "Send for renewal" })).toBeInTheDocument()
    expect(screen.queryByTestId("paper-Mayor's Permit")).not.toBeInTheDocument()
  })
})
