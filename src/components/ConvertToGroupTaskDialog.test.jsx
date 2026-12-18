import { screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import ConvertToGroupTaskDialog from "./ConvertToGroupTaskDialog"
import { taskService } from "@/services/taskService"
import { createTestQueryClient, renderWithProviders, setupUser } from "@/test/support"
import { approvalQueueKey } from "@/components/purchase-request/queryKeys"

/**
 * After a task becomes a Group Task, the lists that showed the old task (and
 * the approval counts that counted it) are read again, so it doesn't linger as
 * a plain task until the cache goes stale.
 */
describe("ConvertToGroupTaskDialog", () => {
  it("refreshes the task lists, group task lists and approval counts after converting", async () => {
    vi.spyOn(taskService, "convertToGroupTask").mockResolvedValue("group-1")
    const client = createTestQueryClient()
    const invalidate = vi.spyOn(client, "invalidateQueries")
    const onConverted = vi.fn()
    const user = setupUser()

    renderWithProviders(
      <ConvertToGroupTaskDialog open onOpenChange={() => {}} task={{ id: "task-1", loggedById: "me" }} onConverted={onConverted} />,
      { client },
    )

    await user.click(screen.getByRole("button", { name: /convert/i }))

    await waitFor(() => expect(onConverted).toHaveBeenCalledWith("group-1"))
    const keys = invalidate.mock.calls.map(([arg]) => JSON.stringify(arg?.queryKey))
    expect(keys).toContain(JSON.stringify(["tasks"]))
    expect(keys).toContain(JSON.stringify(["groupTasks"]))
    expect(keys).toContain(JSON.stringify(["dashboardTasks"]))
    expect(keys).toContain(JSON.stringify(approvalQueueKey))
  })
})
