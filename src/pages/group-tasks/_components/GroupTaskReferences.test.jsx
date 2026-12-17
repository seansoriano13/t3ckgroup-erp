/**
 * #1607: the pinned References on a Group Task made by hand.
 *
 * A Reference shows the record's number and title when the viewer can read it, only its kind when they
 * cannot, and "No longer available" when it is gone. Only the creator and managers get Add and Remove.
 * A task an SOR stage created shows no box at all.
 */
import { screen, fireEvent, waitFor } from "@testing-library/react"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { MemoryRouter } from "react-router"
import { renderWithProviders as render } from "@/test/support"
import GroupTaskReferences from "./GroupTaskReferences"
import { groupTaskReferenceService } from "@/services/groupTaskReferenceService"
import { openRecordWindow } from "@/utils/recordLink"

vi.mock("@/lib/supabase", () => ({ supabase: {} }))
vi.mock("@/utils/recordLink", async (importOriginal) => ({ ...(await importOriginal()), openRecordWindow: vi.fn() }))
vi.mock("@/services/groupTaskReferenceService", async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    groupTaskReferenceService: { list: vi.fn(), search: vi.fn(), add: vi.fn(), remove: vi.fn() },
  }
})

const task = { id: "task-1", stage_action_id: null, opportunity_id: null }
const refs = [
  { id: "r1", kind: "PURCHASE_REQUEST", recordId: "pr-1", state: "open", number: "PR-0001", title: "Rope kit" },
  { id: "r2", kind: "SOR", recordId: "sor-1", state: "open", number: "SOR-0042", title: "Rescue gear" },
  { id: "r3", kind: "IPAS", recordId: "ipas-1", state: "no-access", number: null, title: null },
  { id: "r4", kind: "CANVASS", recordId: "cnv-1", state: "gone", number: null, title: null },
]

beforeEach(() => {
  vi.clearAllMocks()
  groupTaskReferenceService.list.mockResolvedValue(refs)
  groupTaskReferenceService.remove.mockResolvedValue()
})

describe("GroupTaskReferences", () => {
  it("shows number and title for a readable record, and a click opens it", async () => {
    render(<MemoryRouter><GroupTaskReferences task={task} /></MemoryRouter>)
    const request = await screen.findByRole("button", { name: /PR-0001 · Rope kit/ })
    fireEvent.click(request)
    expect(openRecordWindow).toHaveBeenCalledWith({ id: "pr-1", type: "PURCHASE_REQUEST" })
    const sor = screen.getByRole("link", { name: /SOR-0042 · Rescue gear/ })
    expect(sor.getAttribute("href")).toContain("sor-1")
  })

  it("shows only the kind for a record the viewer cannot read, with no link", async () => {
    render(<MemoryRouter><GroupTaskReferences task={task} /></MemoryRouter>)
    expect(await screen.findByText("An IPAS you can't open")).toBeTruthy()
    expect(screen.queryByRole("link", { name: /IPAS/ })).toBeNull()
  })

  it("says No longer available for a deleted record", async () => {
    render(<MemoryRouter><GroupTaskReferences task={task} /></MemoryRouter>)
    expect(await screen.findByText("No longer available")).toBeTruthy()
  })

  it("gives a member no Add or Remove", async () => {
    render(<MemoryRouter><GroupTaskReferences task={task} canEdit={false} /></MemoryRouter>)
    await screen.findByText("No longer available")
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull()
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull()
  })

  it("lets an editor remove a Reference", async () => {
    render(<MemoryRouter><GroupTaskReferences task={task} canEdit /></MemoryRouter>)
    const remove = await screen.findByRole("button", { name: "Remove Purchase Request Reference" })
    fireEvent.click(remove)
    await waitFor(() => expect(groupTaskReferenceService.remove).toHaveBeenCalledWith("r1"))
  })

  it("shows nothing on a task an SOR stage created", async () => {
    const { container } = render(
      <GroupTaskReferences task={{ ...task, stage_action_id: "a1", opportunity_id: "o1" }} canEdit />,
    )
    expect(container.querySelector("section")).toBeNull()
    expect(groupTaskReferenceService.list).not.toHaveBeenCalled()
  })

  it("shows nothing to a member when there are none", async () => {
    groupTaskReferenceService.list.mockResolvedValue([])
    const { container } = render(<MemoryRouter><GroupTaskReferences task={task} canEdit={false} /></MemoryRouter>)
    await waitFor(() => expect(groupTaskReferenceService.list).toHaveBeenCalled())
    expect(container.querySelector("section")).toBeNull()
  })
})
