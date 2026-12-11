/** The IPAS Chat's files read (#1606): one read of the messages that carry attachments. */
import { describe, expect, it } from "vitest"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { ipasChatService } from "./ipasChatService"

function seedIpas() {
  const author = makeEmployee({ name: "Fe Lim" })
  const ipas = db.seed("ipas", { number: "TGIPAS_301", po_number: "P03000", priority: "high", source: "local", purpose: "inventory", odoo_copy: {}, created_by: author.id })
  return { author, ipas }
}

describe("ipasChatService.listAttachments", () => {
  it("returns only the files of messages that carry attachments, newest first", async () => {
    const { author, ipas } = seedIpas()
    const other = db.seed("ipas", { number: "TGIPAS_302", po_number: "P03001", priority: "high", source: "local", purpose: "inventory", odoo_copy: {}, created_by: author.id })
    const post = (ipasId, content, metadata, created_at) => db.seed("ipas_messages", { ipas_id: ipasId, author_id: author.id, content, metadata, created_at })
    post(ipas.id, "old", { attachments: [{ url: "https://files.test/a.pdf", name: "a.pdf" }] }, "2026-11-01T00:00:00Z")
    post(ipas.id, "plain", {}, "2026-11-02T00:00:00Z")
    post(ipas.id, "new", { attachments: [{ url: "https://files.test/b.pdf", name: "b.pdf" }, { url: "https://files.test/c.pdf", name: "c.pdf" }] }, "2026-11-03T00:00:00Z")
    post(other.id, "elsewhere", { attachments: [{ url: "https://files.test/z.pdf", name: "z.pdf" }] }, "2026-11-04T00:00:00Z")

    const files = await ipasChatService.listAttachments(ipas.id)

    expect(files.map((file) => file.attachment.name)).toEqual(["b.pdf", "c.pdf", "a.pdf"])
    expect(files[0]).toMatchObject({ by: "Fe Lim", at: "2026-11-03T00:00:00Z" })
  })

  it("reads nothing without an IPAS", async () => {
    expect(await ipasChatService.listAttachments(null)).toEqual([])
  })
})
