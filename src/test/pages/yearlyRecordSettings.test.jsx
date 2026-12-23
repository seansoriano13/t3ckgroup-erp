import { screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import SettingsPage from "@/pages/settings/index"
import { renderWithProviders, setupUser } from "@/test/support"
import { makeHrEmployee, makeSuperAdmin } from "@/test/factories"
import { stubEdgeFunction, stubRpc } from "@/test/msw/postgrest"

// #1847: Settings > Yearly record. Who may do what is the database's (policy tier, 1847).

const mockUser = vi.hoisted(() => ({ current: null }))
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser.current, logout: vi.fn() }) }))

const file = (name, over = {}) => ({ id: name, name, status: "done", row_counts: { [name]: 3 }, bytes: 10, ...over })
const run = (over = {}) => ({
  id: "r1",
  year: 2026,
  status: "current",
  started_at: "2027-01-05T01:00:00Z",
  finished_at: "2027-01-05T01:01:00Z",
  made_by: "Person A",
  stalled: false,
  failed_file: null,
  error: null,
  files: [file("SORs"), file("Tasks")],
  ...over,
})
const show = (runs, events = []) => stubRpc("yearly_record_overview", { runs, events })

const open = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={["/settings?tab=yearly-record"]}>
      <SettingsPage />
    </MemoryRouter>,
  )

const button = (name) => screen.findByRole("button", { name, hidden: true })

describe("Settings > Yearly record", () => {
  beforeEach(() => {
    mockUser.current = makeSuperAdmin({ name: "Root" })
    vi.restoreAllMocks()
  })

  it("is not there for anyone but a Super Admin", async () => {
    mockUser.current = makeHrEmployee({ name: "Person H" })
    open()
    expect(await screen.findByText("App preferences")).toBeInTheDocument()
    expect(screen.queryByRole("tab", { name: "Yearly record", hidden: true })).not.toBeInTheDocument()
  })

  it("starts a record and asks the server to make it", async () => {
    show([])
    const started = vi.fn(() => "r9")
    const invoked = vi.fn(() => ({ ok: true }))
    stubRpc("yearly_record_start", started)
    stubEdgeFunction("yearly-record", invoked)
    open()

    await waitFor(async () => expect(await button("Make yearly record")).toBeEnabled())
    await setupUser().click(await button("Make yearly record"))

    await waitFor(() => expect(invoked).toHaveBeenCalled())
    expect(started.mock.calls[0][0].p_year).toBeGreaterThanOrEqual(2026)
    expect(invoked.mock.calls[0][0]).toMatchObject({ action: "run", runId: "r9" })
  })

  it("lists a record's files with their row counts, who made it, and the history", async () => {
    show([run()], [{ id: "e1", detail: "The 2026 record is ready.", actor: "Person A", created_at: "2027-01-05T01:01:00Z" }])
    open()

    expect(await button("Download SORs 2026")).toBeInTheDocument()
    expect(screen.getByText("Made Jan 5, 2027 · 9:01 AM by Person A")).toBeInTheDocument()
    expect(screen.getAllByText("3 rows")).toHaveLength(2)
    expect(screen.getByText("The 2026 record is ready.")).toBeInTheDocument()
  })

  it("downloads one file through a link from the server", async () => {
    show([run()])
    const invoked = vi.fn(() => ({ files: [{ name: "yearly-record-2026-SORs.xlsx", path: "/storage/v1/object/sign/x?token=t" }] }))
    stubEdgeFunction("yearly-record", invoked)
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    open()

    await setupUser().click(await button("Download SORs 2026"))

    await waitFor(() => expect(clicked).toHaveBeenCalled())
    expect(invoked.mock.calls[0][0]).toMatchObject({ action: "download", runId: "r1", fileId: "SORs" })
    expect(clicked.mock.instances[0].href).toContain("/storage/v1/object/sign/x?token=t")
  })

  it("shows progress while a new record is made, keeping the old one", async () => {
    show([
      run({ id: "r2", status: "running", files: [file("SORs"), file("Tasks", { status: "working" })] }),
      run(),
    ])
    open()

    expect(await screen.findByText("Making file 2 of 2…")).toBeInTheDocument()
    expect(await button("Download SORs 2026")).toBeInTheDocument()
    expect(await button("Make yearly record")).toBeDisabled()
  })

  it("names the file that failed", async () => {
    show([run({ id: "r2", status: "failed", failed_file: "Canvasses", error: "disk full" }), run()])
    open()

    expect(await screen.findByText("The Canvasses file failed.")).toBeInTheDocument()
    expect(await button("Download all")).toBeEnabled()
  })

  it("says a run has stopped, and lets it be made again", async () => {
    show([run({ status: "running", stalled: true, finished_at: null })])
    open()

    expect(await screen.findByText("Stopped part way. Make it again.")).toBeInTheDocument()
    expect(await button("Make yearly record")).toBeEnabled()
  })
})
