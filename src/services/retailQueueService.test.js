import { describe, expect, it } from "vitest"
import { getRetailQueue } from "./retailQueueService"
import { db } from "@/test/db/store"

describe("getRetailQueue", () => {
  it("returns every dismissed order when there are more than 1,000, and only that status", async () => {
    db.seed(
      "odoo_retail_queue",
      Array.from({ length: 1200 }, (_, i) => ({ odoo_so_number: `SO${i}`, odoo_so_id: i + 1, odoo_partner_name: "Walk-in", odoo_amount: 100, status: "dismissed" })),
    )
    db.seed("odoo_retail_queue", { odoo_so_number: "SO-PENDING", odoo_so_id: 99999, odoo_partner_name: "Walk-in", odoo_amount: 100, status: "pending" })

    const dismissed = await getRetailQueue({ status: "dismissed" })
    const pending = await getRetailQueue()

    expect(dismissed).toHaveLength(1200)
    expect(pending.map((r) => r.odoo_so_number)).toEqual(["SO-PENDING"])
  })
})
