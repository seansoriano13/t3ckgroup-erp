import { describe, expect, it } from "vitest"
import { opexReportService } from "./opexReportService"
import { db } from "@/test/db/store"

describe("opexReportService.list", () => {
  it("returns every report with its snapshot when there are more than 1,000", async () => {
    const reports = db.seed(
      "opex_reports",
      Array.from({ length: 1200 }, (_, i) => ({ s0_number: `S${10000 + i}` })),
    )
    db.seed("opex_report_snapshots", { report_id: reports[0].id })

    const listed = await opexReportService.list()

    expect(listed).toHaveLength(1200)
    expect(listed.find((r) => r.id === reports[0].id).snapshot?.report_id).toBe(reports[0].id)
  })
})
