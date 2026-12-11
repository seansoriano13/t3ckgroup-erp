/**
 * The IPAS History's Files list (#1606): every kind of file, grouped, newest first, each row naming
 * its file and what it belongs to. The Chat's files come from the fake database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, within } from "@testing-library/react"
import { renderWithProviders } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import IpasFilesList from "./IpasFilesList"
import { ipasChatService } from "@/services/ipasChatService"

let ipasRow, ipas

beforeEach(() => {
  const poster = makeEmployee({ name: "Fe Lim" })
  ipasRow = db.seed("ipas", { number: "TGIPAS_201", po_number: "P02000", priority: "high", source: "local", purpose: "inventory", odoo_copy: {}, created_by: poster.id })
  db.seed("ipas_messages", {
    ipas_id: ipasRow.id,
    author_id: poster.id,
    content: "Bill attached",
    metadata: { attachments: [{ url: "https://files.test/chat-bill.pdf", name: "chat-bill.pdf", type: "application/pdf" }] },
    created_at: "2026-11-05T00:00:00Z",
  })
  db.seed("ipas_messages", { ipas_id: ipasRow.id, author_id: poster.id, content: "No file here", metadata: {}, created_at: "2026-11-06T00:00:00Z" })
  ipas = {
    id: ipasRow.id,
    documents: [
      {
        id: "d1",
        label: "Packing List",
        files: [
          { id: "f1", url: "https://files.test/old.pdf", fileName: "old.pdf", at: "2026-10-01T00:00:00Z", by: "Ben Cruz" },
          { id: "f2", url: "https://files.test/new.pdf", fileName: "new.pdf", at: "2026-10-09T00:00:00Z", by: "Ben Cruz" },
        ],
      },
    ],
    compliance_requirements: [
      { id: "r1", kind: { label: "Import permit" }, files: [{ id: "c1", url: "https://files.test/permit.pdf", file_name: "permit.pdf", created_at: "2026-10-03T00:00:00Z", creator: { name: "Lo Reyes" } }] },
    ],
    payments: [{ id: "p1", paid_on: "2026-10-04", creator: { name: "Fe Lim" }, created_at: "2026-10-04T01:00:00Z", proofFiles: [{ id: "pf1", url: "https://files.test/proof.pdf", fileName: "proof.pdf" }] }],
    charges: [{ id: "ch1", kindLabel: "Bank charge", attachment_url: "https://files.test/charge.pdf", creator: { name: "Fe Lim" }, created_at: "2026-10-05T00:00:00Z" }],
    freight_attachment_url: "https://files.test/freight.pdf",
  }
})

describe("the IPAS Files list", () => {
  it("lists each kind of file in its group and says what it belongs to", async () => {
    renderWithProviders(<IpasFilesList ipas={ipas} />)
    expect(await screen.findByText("chat-bill.pdf")).toBeInTheDocument()

    const groups = screen.getAllByRole("region").map((group) => group.getAttribute("aria-label"))
    expect(groups).toEqual(["Documents", "Compliance Requirements", "Payments", "Charges and freight", "Chat"])

    const documents = screen.getByTestId("ipas-files-group-documents")
    const names = within(documents).getAllByTestId("ipas-files-row").map((row) => row.textContent)
    expect(names[0]).toContain("new.pdf")
    expect(names[1]).toContain("old.pdf")
    expect(names[0]).toContain("Packing List")
    expect(names[0]).toContain("Ben Cruz")

    expect(within(screen.getByTestId("ipas-files-group-compliance")).getByText(/Import permit/)).toBeInTheDocument()
    expect(within(screen.getByTestId("ipas-files-group-payments")).getByText(/Payment of/)).toBeInTheDocument()
    expect(within(screen.getByTestId("ipas-files-group-charges")).getByText("Freight")).toBeInTheDocument()
    expect(within(screen.getByTestId("ipas-files-group-charges")).getByText(/Charge · Bank charge/)).toBeInTheDocument()
    expect(within(screen.getByTestId("ipas-files-group-chat")).getByText(/Chat · Fe Lim/)).toBeInTheDocument()
  })

  it("opens a file in a new tab from its name", async () => {
    renderWithProviders(<IpasFilesList ipas={ipas} />)
    const link = (await screen.findByText("new.pdf")).closest("a")
    expect(link).toHaveAttribute("href", "https://files.test/new.pdf")
    expect(link).toHaveAttribute("target", "_blank")
  })

  it("says so when the IPAS holds no file", async () => {
    renderWithProviders(<IpasFilesList ipas={{ id: "none" }} />)
    expect(await screen.findByText("No files on this IPAS.")).toBeInTheDocument()
  })

  it("says the Chat's files could not be loaded, instead of implying there are none", async () => {
    vi.spyOn(ipasChatService, "listAttachments").mockRejectedValue(new Error("down"))
    renderWithProviders(<IpasFilesList ipas={{ id: "none" }} />)
    expect(await screen.findByText("Could not load the Chat's files.")).toBeInTheDocument()
    expect(screen.queryByText("No files on this IPAS.")).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it("still lists the other files when only the Chat read fails", async () => {
    vi.spyOn(ipasChatService, "listAttachments").mockRejectedValue(new Error("down"))
    renderWithProviders(<IpasFilesList ipas={ipas} />)
    expect(await screen.findByText("Could not load the Chat's files.")).toBeInTheDocument()
    expect(screen.getByText("new.pdf")).toBeInTheDocument()
    vi.restoreAllMocks()
  })
})
