import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { setupUser } from "@/test/support"

vi.mock("@/services/faqService", () => ({
  loadFAQFromDB: () => Promise.resolve([]),
}))
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { role: "employee" } }),
}))

import WrittenAnswers from "@/components/help/WrittenAnswers"

const renderModal = (props) =>
  render(
    <MemoryRouter>
      <WrittenAnswers isOpen onClose={() => {}} {...props} />
    </MemoryRouter>
  )

describe("WrittenAnswers", () => {
  it("shows the Written answers panel when open and nothing when closed", () => {
    const { rerender } = renderModal({ isOpen: false })
    expect(screen.queryByText("Written answers")).not.toBeInTheDocument()
    rerender(
      <MemoryRouter>
        <WrittenAnswers isOpen onClose={() => {}} />
      </MemoryRouter>
    )
    expect(screen.getByText("Written answers")).toBeInTheDocument()
  })

  it("closes on Escape", async () => {
    const user = setupUser()
    const onClose = vi.fn()
    renderModal({ onClose })
    expect(screen.getByText("Written answers")).toBeInTheDocument()
    await user.keyboard("{Escape}")
    expect(onClose).toHaveBeenCalled()
  })

  it("stays open on a click inside the panel and exposes it as a dialog", async () => {
    const user = setupUser()
    const onClose = vi.fn()
    renderModal({ onClose })
    await user.click(screen.getByText("Written answers"))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })
})
