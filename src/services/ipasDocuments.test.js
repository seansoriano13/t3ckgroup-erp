import { beforeEach, describe, expect, it } from "vitest"
import { ipasService } from "./ipasService"
import { db } from "@/test/db/store"
import { http, HttpResponse } from "msw"
import { server, stubEdgeFunction, stubRpc } from "@/test/msw/server"
import { makeEmployee } from "@/test/factories"
import { seedIpasOptions, stubIpasRpcs } from "@/test/stubs/ipasRpc"
import { IPAS_STATUS_SOURCE, ipasStatusesFor } from "@/constants/ipas"
import { supabase } from "@/lib/supabase"
import { filingChecklist, unfiledDocuments } from "@/utils/ipasDocuments"

/**
 * IPAS documents, Supplier Origin and the buyer track (#246) through the
 * service, against the fake database with the RPCs re-implemented on its store
 * and Odoo stubbed. The database rules (who may write what, the CHECKs) are the
 * policy tier's (60-ipas-documents-statuses); what is proven here is the
 * wiring: the suggestions by Source, the two ticks and their history, With
 * P.O.P following proof of payment, Supplier Origin on Import only, and the
 * source each buyer-track status shows.
 */

const odooPo = (name) => ({
  success: true,
  found: true,
  po: { id: 2552, name, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
  supplier: { id: 553, name: "Scorpe Technologies", contact: null },
  lines: [
    { line_id: 11400, product_id: 5350, name: "Cutter", quantity: 6, unit: "Unit", price_unit: 1250, price_subtotal: 7500, taxes: [], analytic: [], brand: null },
  ],
  receipts: { status: "pending", done: 0, total: 1 },
  bills: { count: 0, draft: 0 },
})

const BASE_URL = import.meta.env.VITE_SUPABASE_URL

describe("ipasService: documents, Supplier Origin and the buyer track", () => {
  let buyer, finance, options

  const asBuyer = () => stubIpasRpcs({ actorId: buyer.id })
  const asFinance = () => stubIpasRpcs({ actorId: finance.id, purchasing: false, money: true })

  beforeEach(() => {
    buyer = makeEmployee({ name: "Buyer", department: "OPERATIONS", has_purchasing_flow: true })
    finance = makeEmployee({ name: "Fe", department: "FINANCE", has_finance_flow: true })
    options = seedIpasOptions((table, row) => db.seed(table, row))
    asBuyer()
  })

  async function raise(source, poNumber) {
    stubEdgeFunction("odoo-po-ipas", odooPo(poNumber))
    return ipasService.create({ poNumber, priority: "high", source, purpose: "inventory" })
  }

  const read = (id) => ipasService.get(id, { refresh: false })
  const eventsOf = (...kinds) => db.rows("ipas_events").filter((e) => kinds.includes(e.kind))
  const labels = (documents) => documents.map((d) => d.label).sort()
  const doc = (opened, label) => opened.documents.find((d) => d.label === label)

  const kindsFor = (source) =>
    Object.values(options.document_kind)
      .filter((k) => k.active && [source, "both"].includes(k.applies_to))
      .map((k) => k.label)
      .sort()

  describe("documents follow the Source", () => {
    it("shows an Import IPAS the Import and Both kinds", async () => {
      const ipas = await raise("import", "P03001")

      const opened = await read(ipas.id)

      expect(labels(opened.documents)).toEqual(kindsFor("import"))
      expect(labels(opened.documents)).toContain("BL or Waybill")
      expect(labels(opened.documents)).toContain("BIR 2307")
      expect(labels(opened.documents)).not.toContain("Quotation (Local)")
      expect(opened.suggestedDocuments).toEqual([])
    })

    it("shows a Local IPAS the Local and Both kinds", async () => {
      const ipas = await raise("local", "P03002")

      const opened = await read(ipas.id)

      expect(labels(opened.documents)).toEqual(kindsFor("local"))
      expect(labels(opened.documents)).toContain("Quotation (Local)")
      expect(labels(opened.documents)).not.toContain("BL or Waybill")
    })

    it("marks each row with its kind's Source and use, and BIR 2307 as a filing item", async () => {
      const ipas = await raise("import", "P03003")

      const opened = await read(ipas.id)

      expect(doc(opened, "BIR 2307")).toMatchObject({ appliesTo: "both", usedFor: "filing", isFiling: true, byHand: false })
      expect(doc(opened, "Proforma Invoice")).toMatchObject({ appliesTo: "import", usedFor: "both", isFiling: true })
      expect(doc(opened, "Waybill")).toMatchObject({ usedFor: "filing", isFiling: true })
    })

    it("starts every row unticked and without an attachment", async () => {
      const ipas = await raise("import", "P03004")

      const opened = await read(ipas.id)

      for (const document of opened.documents) {
        expect(document).toMatchObject({ purchasingHas: false, financeHas: false, ticked: false, attachmentUrl: null })
      }
    })

    it("offers a kind added to the list later, and adds it only when asked", async () => {
      const ipas = await raise("import", "P03005")
      const added = db.seed("ipas_options", {
        list: "document_kind", label: "Insurance Certificate", sort: 500, active: true, applies_to: "import", used_for: "documentation",
      })
      const waybill = doc(await read(ipas.id), "Waybill")
      await ipasService.tickDocument(waybill.id, "purchasing", true)

      const before = await read(ipas.id)
      expect(before.suggestedDocuments.map((k) => k.label)).toEqual(["Insurance Certificate"])
      expect(labels(before.documents)).not.toContain("Insurance Certificate")

      expect(await ipasService.suggestDocuments(ipas.id)).toEqual(["Insurance Certificate"])

      const after = await read(ipas.id)
      expect(labels(after.documents)).toContain("Insurance Certificate")
      expect(after.suggestedDocuments).toEqual([])
      expect(doc(after, "Waybill").purchasingHas).toBe(true)
      expect(db.rows("ipas_documents").some((d) => d.kind_id === added.id)).toBe(true)
      expect(await ipasService.suggestDocuments(ipas.id)).toEqual([])
    })

    it("doesn't suggest a deactivated kind", async () => {
      const waybill = options.document_kind.Waybill
      db.internal.rowsOf("ipas_options").find((r) => r.id === waybill.id).active = false

      const ipas = await raise("import", "P03006")

      expect(labels((await read(ipas.id)).documents)).not.toContain("Waybill")
    })
  })

  describe("adding by hand", () => {
    it("adds a row with its own name, and an Import kind to a Local IPAS", async () => {
      const ipas = await raise("local", "P03010")

      await ipasService.addDocument(ipas.id, { label: "  Warranty card " })
      await ipasService.addDocument(ipas.id, { kindId: options.document_kind["BL or Waybill"].id })

      const opened = await read(ipas.id)
      expect(doc(opened, "Warranty card")).toMatchObject({ byHand: true, kind: null, isFiling: false })
      expect(doc(opened, "BL or Waybill")).toMatchObject({ byHand: false })
      expect(eventsOf("document_added").map((e) => [e.detail.label, e.detail.by_hand])).toEqual([
        ["Warranty card", true],
        ["BL or Waybill", false],
      ])
    })

    it("lists, as addable, the active kinds the IPAS doesn't have", async () => {
      const ipas = await raise("local", "P03011")
      const opened = await read(ipas.id)

      const { kindsToAdd } = await import("@/utils/ipasDocuments")
      const addable = kindsToAdd(opened.options, db.rows("ipas_documents").filter((d) => d.ipas_id === ipas.id)).map((k) => k.label)

      expect(addable).toContain("BL or Waybill")
      expect(addable).not.toContain("Quotation (Local)")
    })

    it("refuses a kind with a name, neither, a duplicate and a bad link", async () => {
      const ipas = await raise("import", "P03012")
      const bl = options.document_kind["BL or Waybill"]

      await expect(ipasService.addDocument(ipas.id, { kindId: bl.id, label: "x" })).rejects.toMatchObject({ code: "IPAS_INVALID" })
      await expect(ipasService.addDocument(ipas.id, {})).rejects.toMatchObject({ code: "IPAS_INVALID" })
      await expect(ipasService.addDocument(ipas.id, { kindId: bl.id })).rejects.toMatchObject({ code: "23505" })
      await ipasService.addDocument(ipas.id, { label: "Memo" })
      await expect(ipasService.addDocument(ipas.id, { label: " memo" })).rejects.toMatchObject({ code: "23505" })
      await expect(
        ipasService.addDocument(ipas.id, { label: "Photo", attachmentUrl: "javascript:alert(1)" }),
      ).rejects.toMatchObject({ code: "22023" })
    })

    it("refuses anyone without Purchasing access", async () => {
      const ipas = await raise("local", "P03013")
      asFinance()

      await expect(ipasService.addDocument(ipas.id, { label: "Memo" })).rejects.toMatchObject({ code: "42501" })
    })
  })

  describe("the two ticks", () => {
    it("lets Purchasing tick Purchasing has it and Finance tick Finance has it, each recorded with who", async () => {
      const ipas = await raise("import", "P03020")
      const waybill = doc(await read(ipas.id), "Waybill")

      await ipasService.tickDocument(waybill.id, "purchasing", true)
      asFinance()
      await ipasService.tickDocument(waybill.id, "finance", true)

      expect(doc(await read(ipas.id), "Waybill")).toMatchObject({ purchasingHas: true, financeHas: true, ticked: true })
      expect(eventsOf("document_ticked").map((e) => [e.actor_id, e.detail.side, e.detail.value, e.detail.label])).toEqual([
        [buyer.id, "purchasing", true, "Waybill"],
        [finance.id, "finance", true, "Waybill"],
      ])
    })

    it("refuses Purchasing ticking Finance has it for them, and Finance ticking Purchasing has it", async () => {
      const ipas = await raise("import", "P03021")
      const waybill = doc(await read(ipas.id), "Waybill")

      await expect(ipasService.tickDocument(waybill.id, "finance", true)).rejects.toMatchObject({ code: "42501" })
      asFinance()
      await expect(ipasService.tickDocument(waybill.id, "purchasing", true)).rejects.toMatchObject({ code: "42501" })

      expect(doc(await read(ipas.id), "Waybill")).toMatchObject({ purchasingHas: false, financeHas: false })
      expect(eventsOf("document_ticked")).toEqual([])
    })

    it("unticks, and records nothing when a tick doesn't change", async () => {
      const ipas = await raise("import", "P03022")
      const waybill = doc(await read(ipas.id), "Waybill")

      await ipasService.tickDocument(waybill.id, "purchasing")
      await ipasService.tickDocument(waybill.id, "purchasing")
      await ipasService.tickDocument(waybill.id, "purchasing", false)

      expect(eventsOf("document_ticked").map((e) => e.detail.value)).toEqual([true, false])
      expect(doc(await read(ipas.id), "Waybill").purchasingHas).toBe(false)
    })

    it("refuses a side that isn't one before asking the database", async () => {
      const ipas = await raise("import", "P03023")
      const waybill = doc(await read(ipas.id), "Waybill")

      await expect(ipasService.tickDocument(waybill.id, "warehouse", true)).rejects.toMatchObject({ code: "IPAS_INVALID" })
    })

    it("refuses a tick on a filed IPAS, Finance's included", async () => {
      const ipas = await raise("import", "P03024")
      const waybill = doc(await read(ipas.id), "Waybill")
      db.internal.rowsOf("ipas").find((r) => r.id === ipas.id).state = "filed"

      await expect(ipasService.tickDocument(waybill.id, "purchasing", true)).rejects.toMatchObject({ code: "55000" })
      asFinance()
      await expect(ipasService.tickDocument(waybill.id, "finance", true)).rejects.toMatchObject({ code: "55000" })
    })
  })

  describe("attachments, removal and the filing checklist", () => {
    it("holds several files on one document, removes one at a time, and keeps both in history", async () => {
      const ipas = await raise("import", "P03030")
      const bir = doc(await read(ipas.id), "BIR 2307")
      const base = "https://res.cloudinary.com/demo/raw/upload"

      for (const name of ["page-1.pdf", "page-2.pdf", "page-3.pdf"]) {
        await ipasService.addDocumentFile(bir.id, { url: ` ${base}/${name} `, fileName: name })
      }
      let shaped = doc(await read(ipas.id), "BIR 2307")
      expect(shaped.files.map((f) => f.fileName)).toEqual(["page-1.pdf", "page-2.pdf", "page-3.pdf"])
      expect(shaped.hasFile).toBe(true)

      await ipasService.removeDocumentFile(shaped.files[1].id)
      shaped = doc(await read(ipas.id), "BIR 2307")
      expect(shaped.files.map((f) => f.fileName)).toEqual(["page-1.pdf", "page-3.pdf"])

      for (const file of shaped.files) await ipasService.removeDocumentFile(file.id)
      shaped = doc(await read(ipas.id), "BIR 2307")
      expect(shaped.files).toEqual([])
      expect(shaped.hasFile).toBe(false)
      expect(eventsOf("document_attachment_set", "document_attachment_removed").map((e) => e.kind)).toEqual([
        "document_attachment_set",
        "document_attachment_set",
        "document_attachment_set",
        "document_attachment_removed",
        "document_attachment_removed",
        "document_attachment_removed",
      ])
    })

    it("treats removing a file that is already gone as done, and still throws on any other error", async () => {
      const ipas = await raise("import", "P03032")
      const doc = await ipasService.addDocument(ipas.id, { label: "Memo" })
      const file = await ipasService.addDocumentFile(doc.id, { url: "https://res.cloudinary.com/demo/raw/upload/a.pdf", fileName: "a.pdf" })

      await ipasService.removeDocumentFile(file.id)
      await expect(ipasService.removeDocumentFile(file.id)).resolves.toBeNull()

      stubRpc("ipas_remove_document_file", () => {
        throw new Error("ipas_remove_document_file: only Purchasing removes files")
      })
      await expect(ipasService.removeDocumentFile(file.id)).rejects.toThrow(/only Purchasing/)
    })

    it("removes a hand-added row, unless Finance has ticked it", async () => {
      const ipas = await raise("import", "P03031")
      const memo = await ipasService.addDocument(ipas.id, { label: "Memo" })
      const ticked = await ipasService.addDocument(ipas.id, { label: "Cover letter" })
      asFinance()
      await ipasService.tickDocument(ticked.id, "finance", true)
      asBuyer()

      await expect(ipasService.removeDocument(ticked.id)).rejects.toMatchObject({ code: "55000" })
      await ipasService.removeDocument(memo.id)

      const left = labels((await read(ipas.id)).documents)
      expect(left).not.toContain("Memo")
      expect(left).toContain("Cover letter")
      expect(eventsOf("document_removed")).toHaveLength(1)
    })

    it("refuses to remove a suggested row (one with a document kind)", async () => {
      const ipas = await raise("import", "P03033")
      const waybill = doc(await read(ipas.id), "Waybill")

      await expect(ipasService.removeDocument(waybill.id)).rejects.toMatchObject({ code: "55000" })

      expect(labels((await read(ipas.id)).documents)).toContain("Waybill")
      expect(eventsOf("document_removed")).toHaveLength(0)
    })

    it("reads the filing checklist off the same rows: a document ticked in section 3 is ticked at Filing", async () => {
      const ipas = await raise("import", "P03032")
      const waybill = doc(await read(ipas.id), "Waybill")
      const bir = doc(await read(ipas.id), "BIR 2307")
      const proforma = doc(await read(ipas.id), "Proforma Invoice")
      await ipasService.tickDocument(waybill.id, "purchasing", true)
      await ipasService.tickDocument(proforma.id, "purchasing", true)

      const opened = await read(ipas.id)
      const checklist = filingChecklist(opened.documents)

      // Proforma is both: documentation and filing, so it is on the checklist too.
      expect(checklist.find((d) => d.label === "Proforma Invoice").ticked).toBe(true)
      expect(checklist.find((d) => d.label === "Waybill").ticked).toBe(true)
      expect(checklist.find((d) => d.label === "BIR 2307").ticked).toBe(false)
      expect(unfiledDocuments(opened.documents).map((d) => d.label)).toContain("BIR 2307")
      expect(unfiledDocuments(opened.documents).map((d) => d.label)).not.toContain("Waybill")
      expect(bir.isFiling).toBe(true)
    })
  })

  describe("the IPAS Status, set by hand (#1154)", () => {
    const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10)
    const stepsOf = async (id) => (await read(id)).statusSteps.map((s) => [s.step, s.on])

    it("starts a new IPAS at Order-Draft, dated its raise day", async () => {
      const ipas = await raise("import", "P03040")

      const opened = await read(ipas.id)

      expect(opened.status).toBe("order_draft")
      expect(opened.statusSteps.map((s) => s.step)).toEqual(["order_draft"])
    })

    it("skips steps and leaves them blank, then deletes the later rows going back, and the history shows both moves", async () => {
      const ipas = await raise("import", "P03041")

      await ipasService.setStatus(ipas.id, "ordered", day(-7))
      await ipasService.setStatus(ipas.id, "in_transit", day(-2))
      expect((await stepsOf(ipas.id)).map(([step]) => step)).toEqual(["order_draft", "ordered", "in_transit"])

      await ipasService.setStatus(ipas.id, "ordered")

      const opened = await read(ipas.id)
      expect(opened.status).toBe("ordered")
      expect(opened.statusSteps.map((s) => s.step)).toEqual(["order_draft", "ordered"])
      expect(eventsOf("status_changed").map((e) => [e.detail.from, e.detail.to])).toEqual([
        ["order_draft", "ordered"],
        ["ordered", "in_transit"],
        ["in_transit", "ordered"],
      ])
      expect(eventsOf("status_changed").at(-1).detail.cleared).toEqual(["in_transit"])
    })

    it("accepts last week and a day before an earlier step, and refuses tomorrow and Done", async () => {
      const ipas = await raise("import", "P03042")

      await ipasService.setStatus(ipas.id, "ordered", day(-7))
      await expect(ipasService.setStatus(ipas.id, "shipped", day(1))).rejects.toMatchObject({ code: "22023" })
      await expect(ipasService.setStatus(ipas.id, "done")).rejects.toMatchObject({ code: "IPAS_INVALID" })
      expect((await read(ipas.id)).status).toBe("ordered")
      await ipasService.setStatus(ipas.id, "shipped", day(-30))
      expect((await read(ipas.id)).status).toBe("shipped")
    })

    it("refuses Customs, Local Hub and Out for Delivery on a Local IPAS, and the picker does not offer them", async () => {
      const ipas = await raise("local", "P03043")

      for (const step of ["customs", "local_hub", "out_for_delivery"]) {
        await expect(ipasService.setStatus(ipas.id, step)).rejects.toMatchObject({ code: "22023" })
      }
      expect(ipasStatusesFor("local")).not.toContain("customs")
      expect(ipasStatusesFor("import")).toContain("customs")
    })

    it("changes the day of a step already reached, even out of order with its neighbours (the page warns)", async () => {
      const ipas = await raise("import", "P03044")
      await ipasService.setStatus(ipas.id, "ordered", day(-9))
      await ipasService.setStatus(ipas.id, "shipped", day(-3))

      await ipasService.setStatusDate(ipas.id, "ordered", day(-5))

      expect((await stepsOf(ipas.id)).find(([step]) => step === "ordered")[1]).toBe(day(-5))
      await ipasService.setStatusDate(ipas.id, "ordered", day(-1))
      expect((await stepsOf(ipas.id)).find(([step]) => step === "ordered")[1]).toBe(day(-1))
      // A step not reached yet has no day to change.
      await expect(ipasService.setStatusDate(ipas.id, "in_production", day(-4))).rejects.toMatchObject({ code: "22023" })
    })

    it("refuses Finance alone, lets Logistics access set it", async () => {
      const ipas = await raise("import", "P03045")

      stubIpasRpcs({ actorId: finance.id, purchasing: false, money: true })
      await expect(ipasService.setStatus(ipas.id, "ordered")).rejects.toMatchObject({ code: "42501" })

      stubIpasRpcs({ actorId: finance.id, purchasing: false, logistics: true })
      await ipasService.setStatus(ipas.id, "ordered")
      expect((await read(ipas.id)).status).toBe("ordered")
    })

    it("keeps On-Hold as a flag over the step", async () => {
      const ipas = await raise("import", "P03046")
      await ipasService.setStatus(ipas.id, "in_transit")

      await ipasService.setOnHold(ipas.id, true, "Waiting on the broker")

      const opened = await read(ipas.id)
      expect(opened.status).toBe("in_transit")
      expect(opened.on_hold).toBe(true)
    })

    it("retires the Supplier Origin and typed status writers", async () => {
      const ipas = await raise("import", "P03047")

      expect(ipasService.setSupplierOrigin).toBeUndefined()
      expect(ipasService.setTypedStatus).toBeUndefined()
      const direct = await supabase.rpc("ipas_set_typed_status", { p_ipas_id: ipas.id, p_status: "delivered", p_date: "2026-10-09" })
      expect(direct.error?.code).toBe("42501")
    })
  })

  describe("the buyer facts", () => {
    const track = async (id) => Object.fromEntries((await read(id)).buyerFacts.map((item) => [item.key, item]))
    const proofUrl = "https://res.cloudinary.com/demo/image/upload/pop.jpg"
    const payment = (over = {}) => ({
      kind: "payment",
      paidOn: "2026-10-01",
      amount: "1000",
      methodId: options.payment_method["Dated Check"].id,
      ...over,
    })

    it("lists only the facts that stay beside the IPAS Status, the same on either Source", async () => {
      const importIpas = await raise("import", "P03050")
      const localIpas = await raise("local", "P03051")
      const facts = ["with_pop", "received_in_odoo", "create_bill", "actual_checking"]

      expect((await read(importIpas.id)).buyerFacts.map((i) => i.key)).toEqual(facts)
      expect((await read(localIpas.id)).buyerFacts.map((i) => i.key)).toEqual(facts)
    })

    it("says where each status came from", async () => {
      const ipas = await raise("import", "P03052")

      const items = await track(ipas.id)

      expect(items.received_in_odoo.source).toBe(IPAS_STATUS_SOURCE.ODOO)
      expect(items.create_bill.source).toBe(IPAS_STATUS_SOURCE.ODOO)
      expect(items.with_pop.source).toBe(IPAS_STATUS_SOURCE.DERIVED)
      expect(items.actual_checking.source).toBe(IPAS_STATUS_SOURCE.STAMPED)
    })

    it("stamps With P.O.P when a payment carries proof, and drops it when the proof goes", async () => {
      const ipas = await raise("local", "P03053")
      expect((await track(ipas.id)).with_pop.ticked).toBe(false)

      const bare = await ipasService.addPayment(ipas.id, payment())
      expect((await track(ipas.id)).with_pop.ticked).toBe(false)

      await ipasService.updatePayment(bare.id, payment({ proofUrl }))
      const stamped = (await track(ipas.id)).with_pop
      expect(stamped).toMatchObject({ ticked: true, source: "derived" })
      expect(stamped.detail).toMatch(/1 payment carries proof/)

      await ipasService.updatePayment(bare.id, payment({ proofUrl: "" }))
      expect((await track(ipas.id)).with_pop.ticked).toBe(false)
    })

    it("stamps With P.O.P from any one of several payments, and drops it with the payment", async () => {
      const ipas = await raise("local", "P03054")
      await ipasService.addPayment(ipas.id, payment())
      const proved = await ipasService.addPayment(ipas.id, payment({ proofUrl, amount: "500" }))
      expect((await track(ipas.id)).with_pop.ticked).toBe(true)

      await ipasService.removePayment(proved.id)

      expect((await track(ipas.id)).with_pop.ticked).toBe(false)
    })

    it("stamps Actual Checking by Purchasing, with who and when, and clears it", async () => {
      const ipas = await raise("local", "P03058")

      await ipasService.stampActualChecking(ipas.id)

      const stamped = (await track(ipas.id)).actual_checking
      expect(stamped).toMatchObject({ ticked: true, source: "stamped", by: { id: buyer.id, name: "Buyer" } })
      expect(stamped.at).toBeTruthy()
      expect(eventsOf("actual_checking_stamped")[0].actor_id).toBe(buyer.id)

      await ipasService.stampActualChecking(ipas.id, { stamped: false })
      expect((await track(ipas.id)).actual_checking).toMatchObject({ ticked: false, by: null })
    })

    it("refuses Actual Checking to Finance", async () => {
      const ipas = await raise("import", "P03059")
      asFinance()

      await expect(ipasService.stampActualChecking(ipas.id)).rejects.toMatchObject({ code: "42501" })
    })
  })

  describe("Item Location", () => {
    it("types an Item Location from the list and shows it, and clears it", async () => {
      const ipas = await raise("local", "P03060")
      const place = options.item_location["BM Office"]

      await ipasService.setItemLocation(ipas.id, place.id)

      expect((await read(ipas.id)).itemLocation).toMatchObject({ id: place.id, label: "BM Office" })
      expect(eventsOf("item_location_changed")[0].detail).toEqual({ from: null, to: "BM Office" })

      await ipasService.setItemLocation(ipas.id, null)
      expect((await read(ipas.id)).itemLocation).toBeNull()
    })

    it("lets a Logistics signer (the Warehouse) type it, and refuses someone on no list (#789)", async () => {
      const ipas = await raise("local", "P03061")
      const place = options.item_location["Marikina Warehouse"]
      const warehouse = makeEmployee({ name: "Aldrin", department: "WAREHOUSE", has_purchasing_flow: false })
      db.seed("ipas_signer_lists", { list_key: "logistics_signed", employee_id: warehouse.id })
      const bystander = makeEmployee({ name: "Bystander", department: "WAREHOUSE", has_purchasing_flow: false })

      stubIpasRpcs({ actorId: bystander.id, purchasing: false })
      await expect(ipasService.setItemLocation(ipas.id, place.id)).rejects.toThrow()

      stubIpasRpcs({ actorId: warehouse.id, purchasing: false })
      await ipasService.setItemLocation(ipas.id, place.id)
      expect((await read(ipas.id)).itemLocation).toMatchObject({ label: "Marikina Warehouse" })
    })

    it("has no TG03 Location: nothing but the typed Item Location is offered", async () => {
      const ipas = await raise("local", "P03061")

      const opened = await read(ipas.id)

      expect(Object.keys(opened)).not.toContain("tg03Location")
      expect(Object.keys(opened).filter((key) => /tg03|transmittal|tsr/i.test(key))).toEqual([])
    })

    it("refuses an option of another list", async () => {
      const ipas = await raise("local", "P03062")

      await expect(ipasService.setItemLocation(ipas.id, options.payment_method.Cash.id)).rejects.toMatchObject({ code: "22023" })
    })
  })

  describe("document kinds in settings", () => {
    it("adds a document kind marked Import/Local/Both and documentation/filing/both, defaulting to both and documentation", async () => {
      const plain = await ipasService.saveOption({ list: "document_kind", label: "Inspection Report" })
      const marked = await ipasService.saveOption({ list: "document_kind", label: "Customs Permit", appliesTo: "import", usedFor: "filing" })

      expect(plain).toMatchObject({ applies_to: "both", used_for: "documentation" })
      expect(marked).toMatchObject({ applies_to: "import", used_for: "filing" })
    })

    it("re-marks a kind without losing its name, and refuses a mark that isn't one", async () => {
      const kind = options.document_kind["Quotation (Local)"]

      const changed = await ipasService.saveOption({ id: kind.id, list: "document_kind", label: "Quotation (Local)", appliesTo: "both", usedFor: "both" })

      expect(changed).toMatchObject({ id: kind.id, applies_to: "both", used_for: "both" })
      await expect(
        ipasService.saveOption({ id: kind.id, list: "document_kind", label: "Quotation (Local)", appliesTo: "everywhere" }),
      ).rejects.toMatchObject({ code: "IPAS_INVALID" })
    })

    it("says so in a sentence when the database refuses a change to an option a filed IPAS uses (22023)", async () => {
      const kind = options.document_kind["Quotation (Local)"]
      server.use(
        http.patch(`${BASE_URL}/rest/v1/ipas_options`, () =>
          HttpResponse.json(
            { code: "22023", message: 'ipas_options: "Quotation (Local)" is used on a filed IPAS. Deactivate it and add a new one instead.', details: null, hint: null },
            { status: 400 },
          ),
        ),
      )

      await expect(ipasService.saveOption({ id: kind.id, list: "document_kind", label: "Price Quote" })).rejects.toMatchObject({
        name: "IpasError",
        code: "IPAS_OPTION_ON_FILED",
        message: expect.stringMatching(/used on a filed IPAS.*Deactivate it and add a new one instead/),
      })
    })

    it("lists the option ids a filed IPAS uses, and only those", async () => {
      const filed = await raise("local", "P03070")
      const open = await raise("local", "P03071")
      const stillOpen = options.freight_service["DHL"]
      const used = options.freight_service.FedEx
      db.internal.rowsOf("ipas").find((r) => r.id === filed.id).state = "filed"
      db.internal.rowsOf("ipas").find((r) => r.id === filed.id).freight_service_id = used.id
      db.internal.rowsOf("ipas").find((r) => r.id === open.id).freight_service_id = stillOpen.id
      db.internal.rowsOf("ipas_documents").filter((d) => d.ipas_id === filed.id).forEach((d) => { d.kind_id = options.document_kind.Waybill.id })

      const ids = await ipasService.listFiledOptionIds()

      expect(ids).toContain(used.id)
      expect(ids).toContain(options.document_kind.Waybill.id)
      expect(ids).not.toContain(stillOpen.id)
    })

    it("lists none when the lookup isn't available", async () => {
      stubIpasRpcs({ actorId: buyer.id, reader: false })

      expect(await ipasService.listFiledOptionIds()).toEqual([])
    })

    it("marks no other list's options", async () => {
      const place = await ipasService.saveOption({ list: "item_location", label: "Back office", appliesTo: "import", usedFor: "filing" })

      expect(place.applies_to ?? null).toBeNull()
      expect(place.used_for ?? null).toBeNull()
    })
  })
})
