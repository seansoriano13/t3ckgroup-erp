import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeAll, describe, expect, it, vi } from "vitest"

import TaskActivityTimeline from "@/components/TaskActivityTimeline.jsx"
import { renderWithProviders } from "@/test/support"
import { db } from "@/test/db/store"
import { makeCategory, makeEmployee, makeTask } from "@/test/factories"

/**
 * Clicking the quote on a reply takes you to the Message it quotes, even when
 * that Message is older than the first page the Chat loaded.
 *
 * Lives under src/test/pages rather than beside the component because
 * Generouted globs src/pages into the route table.
 */

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const ORIGINAL_ID = "8b0d7c1e-0000-4000-8000-000000000001"
const at = (minute) => new Date(Date.UTC(2026, 11, 1, 8, minute)).toISOString()

function seedLongChat() {
  const category = makeCategory({ category_id: "IT-01" })
  const owner = makeEmployee({ name: "Ana Reyes" })
  const boss = makeEmployee({ name: "Ben Cruz" })
  authUser = { id: owner.id, is_head: false, is_hr: false, isSuperAdmin: false }
  const task = makeTask({ logged_by: owner.id, category_id: category.category_id, task_description: "Count the tents" })
  const comment = (minute, extra) => ({ task_id: task.id, type: "COMMENT", created_at: at(minute), ...extra })
  db.seed("task_activity", [
    comment(0, { id: ORIGINAL_ID, author_id: boss.id, content: "Send the tent count before Friday" }),
    ...Array.from({ length: 40 }, (_, i) => comment(i + 1, { author_id: owner.id, content: `Filler ${i + 1}` })),
    comment(50, {
      author_id: owner.id,
      content: "Sending it Thursday",
      metadata: { replyTo: { id: ORIGINAL_ID, authorId: boss.id, authorName: "Ben Cruz", content: "Send the tent count before Friday" } },
    }),
  ])
  return task
}

describe("TaskActivityTimeline — reply quote", () => {
  beforeAll(() => {
    // jsdom has no IntersectionObserver; ChatScroller only uses it to auto-load at the top.
    globalThis.IntersectionObserver ??= class {
      observe() {}
      disconnect() {}
    }
  })

  it("loads older Messages and flashes the one a reply quotes", async () => {
    const task = seedLongChat()
    const user = userEvent.setup()
    renderWithProviders(<TaskActivityTimeline taskId={task.id} entityType="TASK" />)

    expect(await screen.findByText("Sending it Thursday")).toBeInTheDocument()
    // The first page holds the newest 30, so the quoted Message is not loaded yet.
    expect(document.querySelector(`[data-chat-message-id="${ORIGINAL_ID}"]`)).toBeNull()

    await user.click(screen.getByRole("button", { name: /go to ben cruz's original message/i }))

    await waitFor(() =>
      expect(document.querySelector(`[data-chat-message-id="${ORIGINAL_ID}"]`)).toHaveAttribute("data-chat-highlight"),
    )
  })
})
