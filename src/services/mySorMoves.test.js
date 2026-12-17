import { describe, expect, it } from "vitest"
import { opportunityService } from "./opportunityService"
import { db } from "@/test/db/store"
import { makeEmployee, makeOpportunity } from "@/test/factories"

describe("opportunityService.getMySorMoves", () => {
  it("lists a buyer's open request on an SOR even after more than 1,000 settled ones", async () => {
    const buyer = makeEmployee({ name: "Bea Buyer" })
    // One request per SOR, so a long-serving buyer has one per deal.
    const oldSors = Array.from({ length: 1100 }, () => makeOpportunity({ registered_by: buyer.id }))
    const settled = db.seed(
      "purchase_requests",
      oldSors.map((s, i) => ({ title: `Old ${i}`, buyer_id: buyer.id, opportunity_id: s.id })),
    )
    db.seed(
      "purchase_request_items",
      settled.map((r) => ({ request_id: r.id, source: "new", name: "Rope", requested_by: buyer.id, status: "received" })),
    )
    const sor = makeOpportunity({ registered_by: buyer.id })
    const open = db.seed("purchase_requests", { title: "Tents", buyer_id: buyer.id, opportunity_id: sor.id })
    db.seed("purchase_request_items", { request_id: open.id, source: "new", name: "Tent", requested_by: buyer.id })

    const moves = await opportunityService.getMySorMoves(buyer.id)

    expect((moves[sor.id] || []).map((m) => m.id)).toEqual([open.id])
  })
})
