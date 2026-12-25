import { beforeEach, describe, expect, it } from "vitest"
import { prepareCanvassForPrint } from "@/lib/pdf/canvassPrinter"
import { canvassService } from "@/services/canvassService"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"
import { stubCanvassMoneyRpc } from "@/test/stubs/canvassRpc"

describe("prepareCanvassForPrint on a long request", () => {
  beforeEach(() => stubCanvassMoneyRpc({ money: true }))

  it("prints every line with the brand of its Component, for hundreds of Components", async () => {
    const purchaser = makeEmployee({ name: "Marco Dizon", accessRights: { purchasing: "full" } })
    const deal = makeOpportunity({ registered_by: purchaser.id })
    const request = db.seed("purchase_requests", { opportunity_id: deal.id, created_by: purchaser.id, title: "Big supplies" })
    const matrix = db.seed("costing_matrices", { opportunity_id: deal.id })
    const tender = db.seed("costing_tender_lines", { matrix_id: matrix.id, position: 1, tender_specification: "Supplies", quantity: 1 })
    for (let i = 0; i < 300; i++) {
      const component = db.seed("costing_components", { tender_line_id: tender.id, position: i + 1, name: `Part ${i}`, brand: "Petzl" })
      db.seed("purchase_request_items", { request_id: request.id, name: `Item ${i}`, quantity: 1, source: "new", requested_by: purchaser.id, component_id: component.id })
    }
    await canvassService.addSupplier(request.id, { supplierName: "Redleaf" }, purchaser.id)

    const vm = await prepareCanvassForPrint({ requestId: request.id })
    expect(JSON.stringify(vm)).toContain("Item 299")
    expect(JSON.stringify(vm).match(/Petzl/g)?.length ?? 0).toBeGreaterThanOrEqual(300)
  })
})
