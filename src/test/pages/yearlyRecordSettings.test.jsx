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
    expect(screen.queryByRole("tab", { name: /^Yearly record/, hidden: true })).not.toBeInTheDocument()
  })

  it("offers the years from 2026, the first one a record is made for", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2028-01-05T02:00:00Z"))
    try {
      show([])
      open()

      await setupUser().click(await screen.findByRole("combobox", { name: "Year", hidden: true }))
      const options = await screen.findAllByRole("option", { hidden: true })
      expect(options.map((option) => option.textContent)).toEqual(["2028", "2027", "2026"])
    } finally {
      vi.useRealTimers()
    }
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

  const pdfRun = (over) => run({ id: "r2", status: "running", stage: "pdfs", finished_at: null, forms: [], ...over })

  it("says the PDFs start within the hour while the job has not picked the record up", async () => {
    show([pdfRun({ waiting: true })])
    open()

    expect(await screen.findByText("The Excel files are made. The PDFs start within the hour.")).toBeInTheDocument()
    expect(await button("Make yearly record")).toBeDisabled()
  })

  it("shows how far the PDFs are", async () => {
    show([pdfRun({ waiting: false, forms: [{ form: "ipas", name: "IPAS", expected: 1, made: 1, failed: [] }] })])
    open()

    expect(await screen.findByText("Making the PDFs: 1 of 7 forms done…")).toBeInTheDocument()
  })

  it.each([
    ["waiting", { waiting: true }, "The PDFs did not start. Make it again."],
    ["working", { waiting: false }, "Making the PDFs stopped part way. Make it again."],
  ])("says when the PDFs have stopped while %s", async (_when, over, text) => {
    show([pdfRun({ ...over, stalled: true })])
    open()

    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(await button("Make yearly record")).toBeEnabled()
  })

  it("says when the PDFs could not be made", async () => {
    show([run({ id: "r2", status: "failed", stage: "pdfs", failed_file: "PDFs", error: "no browser" }), run()])
    open()

    expect(await screen.findByText("The PDFs could not be made.")).toBeInTheDocument()
  })

  const ipasShort = (failed, made = 0) => ({ form: "ipas", name: "IPAS", expected: made + failed.length, made, failed })

  it("lists the numbers of a try in which every PDF failed", async () => {
    show([run({ id: "r2", status: "failed", stage: "pdfs", failed_file: "PDFs", error: "No PDF could be made.", forms: [ipasShort(["TGIPAS_007", "TGIPAS_009"])] })])
    open()

    expect(await screen.findByText("The PDFs could not be made.")).toBeInTheDocument()
    expect(screen.getByRole("list", { name: "IPAS records without a PDF", hidden: true })).toHaveTextContent("TGIPAS_007TGIPAS_009")
  })

  it("says the last record was kept, and does not show the same list twice", async () => {
    const kept = "Some PDFs could not be made, so the last record was kept."
    show([
      run({ id: "r2", status: "failed", stage: "pdfs", failed_file: "PDFs", error: kept, forms: [ipasShort(["TGIPAS_007"], 1)] }),
      run({ forms: [ipasShort(["TGIPAS_007"], 1)] }),
    ])
    open()

    expect(await screen.findByText(kept)).toBeInTheDocument()
    expect(screen.getAllByRole("list", { name: "IPAS records without a PDF", hidden: true })).toHaveLength(1)
  })

  it("counts the PDFs of a record and lists the ones that could not be made, by number", async () => {
    show([
      run({
        files: [file("SORs"), file("IPAS PDFs", { row_counts: { PDFs: 1 } })],
        forms: [
          { form: "ipas", name: "IPAS", expected: 3, made: 1, failed: ["TGIPAS_007", "TGIPAS_009"] },
          { form: "leave", name: "Leave", expected: 0, made: 0, failed: [] },
        ],
      }),
    ])
    open()

    expect(await screen.findByText("1 PDF")).toBeInTheDocument()
    expect(screen.getByText("IPAS: 2 of 3 PDFs could not be made")).toBeInTheDocument()
    expect(screen.getByRole("list", { name: "IPAS records without a PDF", hidden: true })).toHaveTextContent("TGIPAS_007TGIPAS_009")
    expect(screen.queryByText(/Leave:/)).not.toBeInTheDocument()
  })
})
