import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen } from "@testing-library/react"
import { RouterProvider, createMemoryRouter } from "react-router"
import { renderWithProviders, setupUser } from "@/test/support"

/**
 * E5: when the FAQ couldn't be read, the editor opened empty, and Save (or a new category,
 * then Save) wrote that empty FAQ over the real one. A failed read now shows no editor and
 * no Save, only Try again.
 */

const faq = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }))
vi.mock("@/services/faqService", () => ({ loadFAQFromDB: faq.load, saveFAQToDB: faq.save }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: 101, name: "Editor" } }) }))

import FAQEditorPage from "@/pages/settings/FAQEditor"

const renderEditor = () => {
  const router = createMemoryRouter([{ path: "/settings/faq", element: <FAQEditorPage /> }], { initialEntries: ["/settings/faq"] })
  return renderWithProviders(<RouterProvider router={router} />)
}

describe("FAQ editor after a failed read (E5)", () => {
  beforeEach(() => {
    faq.load.mockReset()
    faq.save.mockReset().mockResolvedValue(undefined)
  })

  it("offers Try again instead of an empty editor, and never saves", async () => {
    faq.load.mockRejectedValueOnce(new Error("offline"))
    renderEditor()

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't be loaded")
    expect(screen.queryByRole("button", { name: /Add category/ })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Save changes/ })).toBeDisabled()
    expect(screen.getByRole("button", { name: /Clear all/ })).toBeDisabled()
    expect(faq.save).not.toHaveBeenCalled()
  })

  it("loads the FAQ on Try again", async () => {
    faq.load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([
      { id: "cat-1", label: "Leave", icon: "BookOpen", color: "#000", items: [] },
    ])
    renderEditor()

    await setupUser().click(await screen.findByRole("button", { name: "Try again" }))

    expect(await screen.findByRole("button", { name: /Add category/ })).toBeInTheDocument()
    expect(screen.getAllByText("Leave").length).toBeGreaterThan(0)
    expect(screen.getByRole("button", { name: /Save changes/ })).toBeEnabled()
  })
})
