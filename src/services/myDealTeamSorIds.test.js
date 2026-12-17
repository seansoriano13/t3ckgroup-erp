import { describe, expect, it } from "vitest"
import { opportunityService } from "./opportunityService"
import { stubRpc } from "@/test/msw/server"

describe("opportunityService.getMyDealTeamSorIds", () => {
  it("returns every SOR when the person is on more than 1,000 Deal Teams", async () => {
    const ids = Array.from({ length: 1300 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`)
    stubRpc("sor_my_deal_team_sor_ids", () => ids)

    expect(await opportunityService.getMyDealTeamSorIds()).toEqual(ids)
  })
})
