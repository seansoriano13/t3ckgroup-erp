import { describe, expect, it } from "vitest"
import { sorAwardService } from "./sorAwardService"
import { makeOpportunity } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"

/**
 * #746: the Date of Award shows as a badge. The notice about it is now a Stage setting sent by the
 * database (#1401, proved by a policy test), so only the date lookup is covered here.
 */
describe("sorAwardService", () => {
  it("maps SOR ids to their Date of Award, leaving out SORs without one", async () => {
    const awarded = makeOpportunity({ date_of_award: "2026-11-12" })
    const open = makeOpportunity({ date_of_award: null })
    // sor_award_dates is a SECURITY DEFINER function; the stub stands in for its answer.
    stubRpc("sor_award_dates", ({ p_opportunity_ids }) =>
      [awarded, open]
        .filter((o) => p_opportunity_ids.includes(o.id) && o.date_of_award)
        .map((o) => ({ id: o.id, date_of_award: o.date_of_award })),
    )

    const map = await sorAwardService.forSors([awarded.id, open.id])

    expect(map.get(awarded.id)).toBe("2026-11-12")
    expect(map.has(open.id)).toBe(false)
  })

  it("keeps every Date of Award when more than 1,000 SORs have one", async () => {
    const ids = Array.from({ length: 1050 }, () => crypto.randomUUID())
    stubRpc("sor_award_dates", ({ p_opportunity_ids }) =>
      p_opportunity_ids.map((id) => ({ id, date_of_award: "2026-11-12" })),
    )

    const map = await sorAwardService.forSors(ids)

    expect(map.size).toBe(1050)
  })
})
