import { describe, it, expect, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { setupUser } from "@/test/support"

/**
 * E7: saving a Memo's audience adds or removes people to sign, on the same Version, so the
 * open signing list (keyed by Memo and Version) has to be read again.
 */

vi.mock("@/services/memoService", () => ({
  departmentKey: (d) => String(d).trim().toLowerCase(),
  memoService: { departments: vi.fn(async () => ["Sales", "Finance"]), setAudience: vi.fn(async () => {}) },
}))

import AudienceDialog from "./AudienceDialog"

describe("AudienceDialog", () => {
  it("reads the signing list again after the audience is saved", async () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const memo = { id: "m1", number: "MEMO-1", audience_all: false, audience_departments: ["Sales"], version: { id: "v1" } }
    render(
      <QueryClientProvider client={queryClient}>
        <AudienceDialog memo={memo} open onOpenChange={() => {}} />
      </QueryClientProvider>,
    )

    await setupUser().click(await screen.findByRole("button", { name: "Save" }))

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["memoSigning", "m1"] }))
  })
})
