import { describe, expect, it, vi } from "vitest"
import { invalidateOpportunityQueries } from "./invalidateOpportunityQueries"

describe("invalidateOpportunityQueries", () => {
  it("refreshes the Commission Dashboard when a deal goes Lost or comes back (M3)", () => {
    const queryClient = { invalidateQueries: vi.fn() }
    invalidateOpportunityQueries(queryClient)
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["commissionDashboard"] })
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["opportunities"] })
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["commissionWonProjects"] })
  })
})
