import { screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { TASK_STATUS } from "@/constants/status.js"
import { db } from "@/test/db/store"
import { makeCategory, makeEmployee, makeHead, makeHrEmployee, makeSuperAdmin, makeTask } from "@/test/factories"
import { renderWithProviders, setupUser } from "@/test/support"
import { waitForNetworkIdle } from "@/test/network"

/**
 * End-to-end journeys through the approval queues.
 *
 * Deliberately few, and deliberately whole: each one is a route a real reviewer
 * walks from landing on the page to the row changing in the database — mount
 * the page, let it fetch, read the queue, act, and check what the next person
 * would see. Nothing is stubbed between the page and the database except the
 * session, because "who is signed in" is the one thing a test has to assert
 * rather than perform.
 *
 * The narrow rules these journeys pass through are covered far more cheaply one
 * layer down: pure queue logic in src/utils/approvalQueue.test.js, and the
 * component-to-service wiring in src/test/pages/approvalReview.test.jsx. Add a
 * journey here only for a path a user actually takes end to end.
 *
 * Lives under src/test/pages rather than beside the pages: Generouted routes
 * every file under src/pages with a hardcoded glob, so a test left there
 * becomes a route and pulls this harness into the production bundle.
 */

const mockUser = vi.hoisted(() => ({ current: null }))
const auth = () => ({ user: mockUser.current, isAuthLoading: false })

vi.mock("@/context/AuthContext", () => ({ useAuth: auth }))
vi.mock("@/pages/../context/AuthContext", () => ({ useAuth: auth }))

const HOUR = 60 * 60 * 1000
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString()

let author
let colleague
let reviewer
let category

beforeEach(() => {
    author = makeEmployee({ name: "Ana Cruz" })
    colleague = makeEmployee({ name: "Ben Reyes" })
    reviewer = makeHead({ name: "Head Ito" })
    category = makeCategory({ category_id: "IT-01", description: "IT Support" })
    mockUser.current = null
})

/** A task sitting in the manager's queue, reported to the reviewer. */
function pendingTask(overrides = {}) {
    return makeTask({
        logged_by: author.id,
        category_id: category.category_id,
        reported_to: reviewer.id,
        status: TASK_STATUS.INCOMPLETE,
        created_at: ago(2),
        ...overrides,
    })
}

async function renderPage(Page, as) {
    mockUser.current = as
    const result = renderWithProviders(
        <MemoryRouter>
            <Page />
        </MemoryRouter>,
    )
    await waitForQueue()
    return result
}

/** Waits for the initial fetch to settle into a rendered queue or empty state. */
async function waitForQueue() {
    await waitFor(
        () => {
            expect(screen.queryByText(/loading/i)).not.toBeInTheDocument()
        },
        { timeout: 5000 },
    )
}

const rowOf = (taskId) => db.rows("tasks").find((t) => t.id === taskId)

const loadTasksPage = async () =>
    (await import("@/pages/approvals/tasks/index.jsx")).default

// HR verification is a step on Task Approvals, not a page of its own.
const loadHrPage = loadTasksPage

describe("approval journeys", () => {
    it("a manager grades a task from their queue and it leaves the queue", { timeout: 20000 }, async () => {
        const user = setupUser()
        const task = pendingTask({ task_description: "Replace the office switch" })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)

        // The task is waiting in the table; clicking it opens the review sheet.
        await user.click(await screen.findByText("Replace the office switch"))

        await user.click(await screen.findByRole("button", { name: /^4$/ }))
        await user.type(
            screen.getByPlaceholderText(/add evaluation remarks/i),
            "Clean install, receipt attached",
        )
        await user.click(screen.getByRole("button", { name: /^approve$/i }))

        await waitFor(() => expect(rowOf(task.id).status).toBe(TASK_STATUS.COMPLETE))
        const row = rowOf(task.id)
        expect(row.grade).toBe(4)
        expect(row.remarks).toBe("Clean install, receipt attached")
        expect(row.evaluated_by).toBe(reviewer.id)

        // And the queue no longer offers it for grading.
        await waitFor(() => {
            expect(
                screen.queryByPlaceholderText(/add evaluation remarks/i),
            ).not.toBeInTheDocument()
        })
        expect(screen.getByText(/queue is clear/i)).toBeInTheDocument()
    })

    it("a manager sends a task back and the employee gets the reason", { timeout: 20000 }, async () => {
        const user = setupUser()
        const task = pendingTask({ task_description: "Quarterly stock count" })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)

        await user.click(await screen.findByText("Quarterly stock count"))

        await user.type(
            await screen.findByPlaceholderText(/add evaluation remarks/i),
            "Counts do not match the ledger",
        )
        await user.click(screen.getByRole("button", { name: /^return$/i }))

        await waitFor(() =>
            expect(rowOf(task.id).status).toBe(TASK_STATUS.NOT_APPROVED),
        )
        expect(rowOf(task.id).remarks).toBe("Counts do not match the ledger")
    })

    it("a manager triages a whole queue from the keyboard without touching the mouse", async () => {
        const user = setupUser()
        const first = pendingTask({
            task_description: "Patch the firewall",
            created_at: ago(5),
        })
        const second = pendingTask({
            task_description: "Rotate the backup tapes",
            created_at: ago(4),
        })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)
        await waitFor(() => {
            expect(screen.getAllByText("Patch the firewall").length).toBeGreaterThan(0)
        })

        // Enter opens the first row; grade and approve it, and the sheet moves
        // straight on to the second.
        await user.keyboard("{Enter}")
        await screen.findByPlaceholderText(/add evaluation remarks/i)
        await user.keyboard("5")
        await user.keyboard("{Enter}")
        await waitFor(() => expect(rowOf(first.id).status).toBe(TASK_STATUS.COMPLETE))

        await waitFor(() => {
            expect(screen.getAllByText("Rotate the backup tapes").length).toBeGreaterThan(0)
        })
        await user.keyboard("3")
        await user.keyboard("{Enter}")

        await waitFor(() => expect(rowOf(second.id).status).toBe(TASK_STATUS.COMPLETE))
        expect(rowOf(first.id).grade).toBe(5)
        expect(rowOf(second.id).grade).toBe(3)
    })

    it("a manager narrows a busy queue to one person before grading", async () => {
        const user = setupUser()
        const hers = pendingTask({ task_description: "Replace the office switch" })
        makeTask({
            logged_by: colleague.id,
            category_id: category.category_id,
            reported_to: reviewer.id,
            status: TASK_STATUS.INCOMPLETE,
            task_description: "Reconcile the petty cash",
            created_at: ago(3),
        })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)
        await waitFor(() => {
            expect(screen.getAllByText("Reconcile the petty cash").length).toBeGreaterThan(0)
        })

        // The "Logged by" filter names everyone with work in the queue. Below 1536px it
        // sits under Filters, after the My team / System-wide switch.
        await user.click(screen.getByRole("button", { name: /^filters/i }))
        await user.click((await screen.findAllByRole("button", { name: /^logged by$/i })).find((b) => !b.closest("table")))
        await user.click(await screen.findByRole("button", { name: "Ana Cruz (1)" }))

        await waitFor(() => {
            expect(screen.queryAllByText("Reconcile the petty cash")).toHaveLength(0)
        })
        expect(screen.getAllByText("Replace the office switch").length).toBeGreaterThan(0)
        expect(hers.logged_by).toBe(author.id)
    })

    it("a manager splits the backlog out from today's work", async () => {
        const user = setupUser()
        pendingTask({ task_description: "Patch the firewall", created_at: ago(2) })
        pendingTask({ task_description: "Archive the 2025 tickets", created_at: ago(120) })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)
        await waitFor(() => {
            expect(screen.getAllByText("Archive the 2025 tickets").length).toBeGreaterThan(0)
        })

        await user.click(screen.getByRole("tab", { name: /^overdue/i }))

        await waitFor(() => {
            expect(screen.queryAllByText("Patch the firewall")).toHaveLength(0)
        })
        expect(
            screen.getAllByText("Archive the 2025 tickets").length,
        ).toBeGreaterThan(0)
    })

    it("HR audits a graded task and signs it off for payroll", async () => {
        const user = setupUser()
        const hr = makeHrEmployee({ name: "Hera Dela Cruz" })
        const task = makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Replace the office switch",
            status: TASK_STATUS.COMPLETE,
            grade: 4,
            remarks: "Clean install",
            evaluated_by: reviewer.id,
            hr_verified: false,
            created_at: ago(6),
        })
        const HrVerification = await loadHrPage()

        await renderPage(HrVerification, hr)

        await user.click(await screen.findByText("Replace the office switch"))

        expect(await screen.findByText("Grade 4 of 5")).toBeInTheDocument()
        expect(screen.getByText("Clean install")).toBeInTheDocument()

        await user.type(
            screen.getByPlaceholderText(/add hr audit notes/i),
            "Matches the payroll register",
        )
        await user.click(screen.getByRole("button", { name: /verify & sign/i }))

        await waitFor(() => expect(rowOf(task.id).hr_verified).toBe(true))
        expect(rowOf(task.id).hr_remarks).toBe("Matches the payroll register")
    })

    it("HR sends a task back to the manager and it leaves the verification queue", async () => {
        const user = setupUser()
        const hr = makeHrEmployee({ name: "Hera Dela Cruz" })
        const task = makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Quarterly stock count",
            status: TASK_STATUS.COMPLETE,
            grade: 5,
            evaluated_by: reviewer.id,
            hr_verified: false,
            created_at: ago(6),
        })
        const HrVerification = await loadHrPage()

        await renderPage(HrVerification, hr)
        await user.click(await screen.findByText("Quarterly stock count"))

        await user.type(
            await screen.findByPlaceholderText(/add hr audit notes/i),
            "Payment voucher is missing",
        )
        await user.click(screen.getByRole("button", { name: /^return$/i }))

        await waitFor(() =>
            expect(rowOf(task.id).status).toBe(TASK_STATUS.NOT_APPROVED),
        )
        await waitFor(() => {
            expect(screen.getByText(/queue is clear/i)).toBeInTheDocument()
        })
    })

    it("an HR-only user sees graded work to verify, never work still waiting on a head", async () => {
        const hr = makeHrEmployee({ name: "Hera Dela Cruz" })
        pendingTask({ task_description: "Still with the head" })
        makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Graded and waiting on HR",
            status: TASK_STATUS.COMPLETE,
            grade: 4,
            evaluated_by: reviewer.id,
            hr_verified: false,
            created_at: ago(6),
        })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, hr)

        expect(await screen.findByText("Graded and waiting on HR")).toBeInTheDocument()
        expect(screen.queryByText("Still with the head")).not.toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Verify Graded and waiting on HR" })).toBeInTheDocument()
        await waitForNetworkIdle()
    })

    it("a Super Admin works both steps from one queue, each row naming its step", async () => {
        const admin = makeSuperAdmin({ name: "Bruce Admin" })
        pendingTask({ task_description: "Needs a grade", reported_to: admin.id })
        makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Needs a sign-off",
            status: TASK_STATUS.COMPLETE,
            grade: 5,
            evaluated_by: reviewer.id,
            hr_verified: false,
            created_at: ago(6),
        })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, admin)

        expect(await screen.findByText("Needs a grade")).toBeInTheDocument()
        expect(screen.getByText("Needs a sign-off")).toBeInTheDocument()
        expect(screen.getByText("2/3 · Head grade")).toBeInTheDocument()
        expect(screen.getByText("3/3 · HR verification")).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Grade Needs a grade" })).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Verify Needs a sign-off" })).toBeInTheDocument()
        await waitForNetworkIdle()
    })

    it("a Super Admin narrows the one queue to a single step, and sorts by Stage", async () => {
        const user = setupUser()
        const admin = makeSuperAdmin({ name: "Bruce Admin" })
        pendingTask({ task_description: "Needs a grade", reported_to: admin.id })
        makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Needs a sign-off",
            status: TASK_STATUS.COMPLETE,
            grade: 5,
            evaluated_by: reviewer.id,
            hr_verified: false,
            created_at: ago(6),
        })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, admin)
        expect(await screen.findByText("Needs a grade")).toBeInTheDocument()

        // Below 1536px only the first chip stays on the line; Step sits under Filters.
        await user.click(screen.getByRole("button", { name: /^filters$/i }))
        await user.click(await screen.findByRole("button", { name: /^step$/i }))
        await user.click(await screen.findByRole("button", { name: "HR verification" }))

        await waitFor(() => expect(screen.queryByText("Needs a grade")).not.toBeInTheDocument())
        expect(screen.getByText("Needs a sign-off")).toBeInTheDocument()

        if (!screen.queryByRole("button", { name: /^step: hr verification$/i })) await user.click(screen.getByRole("button", { name: /^filters/i }))
        await user.click(await screen.findByRole("button", { name: /^step: hr verification$/i }))
        await user.click(await screen.findByRole("button", { name: "Any step" }))
        expect(await screen.findByText("Needs a grade")).toBeInTheDocument()

        // The Stage header sorts like the others: Head grade (2/3) before HR verification (3/3).
        const stage = screen.getByRole("columnheader", { name: /stage/i })
        await user.click(within(stage).getByRole("button"))
        expect(stage).toHaveAttribute("aria-sort", "ascending")
        const rows = screen.getAllByText(/Needs a (grade|sign-off)/).map((e) => e.textContent)
        expect(rows).toEqual(["Needs a grade", "Needs a sign-off"])
        await waitForNetworkIdle()
    })

    it("an HR-only user has no Step filter, since they only have the one step", async () => {
        const hr = makeHrEmployee({ name: "Hera Dela Cruz" })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, hr)

        expect(screen.queryByRole("button", { name: /^step$/i })).not.toBeInTheDocument()
        await waitForNetworkIdle()
    })

    it("a reviewer with nothing waiting sees an empty queue rather than an error", async () => {
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)

        await waitFor(() => {
            expect(screen.getByText(/queue is clear/i)).toBeInTheDocument()
        })
    })

    it("a manager reopens an approved task and corrects the grade", async () => {
        const user = setupUser()
        const task = makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Replace the office switch",
            reported_to: reviewer.id,
            status: TASK_STATUS.COMPLETE,
            grade: 2,
            remarks: "Late",
            evaluated_by: reviewer.id,
            hr_verified: false,
            created_at: ago(8),
        })
        const TaskApprovals = await loadTasksPage()

        await renderPage(TaskApprovals, reviewer)

        await user.click(screen.getByRole("tab", { name: /recently approved/i }))
        await user.click(await screen.findByText("Replace the office switch"))

        const edit = await screen.findByRole("button", { name: /edit evaluation/i })
        await user.click(edit)

        await user.click(screen.getByRole("button", { name: /^4$/ }))
        await user.click(screen.getByRole("button", { name: /save changes/i }))

        await waitFor(() => expect(rowOf(task.id).grade).toBe(4))
    })

    it("HR verification queue correctly filters super admins and measures staleness from evaluated_at", async () => {
        const user = setupUser()
        const hr = makeHrEmployee({ name: "Hera HR" })
        const superAdmin = makeSuperAdmin({ name: "Bruce Admin" })

        // Task 1: Logged long ago (60h), but graded just now (1h ago) -> Should be ACTIVE
        makeTask({
            logged_by: author.id,
            category_id: category.category_id,
            task_description: "Active Task",
            status: TASK_STATUS.COMPLETE,
            grade: 5,
            evaluated_by: reviewer.id,
            evaluated_at: ago(1),
            hr_verified: false,
            created_at: ago(60),
        })

        // Task 2: Logged by a super admin
        makeTask({
            logged_by: superAdmin.id,
            category_id: category.category_id,
            task_description: "Admin Task",
            status: TASK_STATUS.COMPLETE,
            grade: 5,
            evaluated_by: reviewer.id,
            evaluated_at: ago(1),
            hr_verified: false,
            created_at: ago(2),
        })

        const HrVerification = await loadHrPage()
        
        // Clear the module-level cache from previous tests so it fetches the new superAdmin
        const { employeeService } = await import("@/services/employeeService.js")
        employeeService.allEmployeesCache = null

        await renderPage(HrVerification, hr)
        await waitForNetworkIdle()

        // 1. Check Tabs (measures staleness from evaluated_at)
        expect(screen.getByRole("tab", { name: /^active.*2/i })).toHaveAttribute("title", "Graded less than 48 hours ago")
        expect(screen.getByRole("tab", { name: /^overdue/i })).toHaveAttribute("title", "Graded 48 hours or more ago")

        // 2. Bruce Admin has a pending task, so it is in the table and the
        // "Logged by" filter offers him.
        expect(screen.getByText("Admin Task")).toBeInTheDocument()
        await user.click(screen.getAllByRole("button", { name: /^logged by$/i }).find((b) => !b.closest("table")))
        expect(await screen.findByRole("button", { name: "Bruce Admin (1)" })).toBeInTheDocument()
        await user.keyboard("{Escape}")

        // 3. The Filters popover holds the rest; "Logged by" lives only on the bar, not twice.
        await user.click(screen.getByRole("button", { name: /^filters$/i }))
        expect(await screen.findByText(/priority/i)).toBeInTheDocument()
        expect(screen.queryByText(/^logged by:/i)).not.toBeInTheDocument()
    })
})


describe("approval slide-over and the URL", () => {
    const Where = () => <output data-testid="where">{useLocation().search}</output>

    async function renderAt(entry) {
        mockUser.current = reviewer
        const TaskApprovals = await loadTasksPage()
        renderWithProviders(
            <MemoryRouter initialEntries={[entry]}>
                <TaskApprovals />
                <Where />
            </MemoryRouter>,
        )
        await waitForQueue()
    }

    it("opening a row writes ?record= and closing clears it", { timeout: 20000 }, async () => {
        const user = setupUser()
        const task = pendingTask({ task_description: "Replace the office switch" })

        await renderAt("/approvals/tasks")
        await user.click(await screen.findByText("Replace the office switch"))

        await waitFor(() =>
            expect(screen.getByTestId("where")).toHaveTextContent(`record=${task.id}`),
        )
        await user.click(screen.getByRole("button", { name: "Close" }))
        await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^$/))
    })

    it("mounting with ?record= reopens that record", { timeout: 20000 }, async () => {
        const task = pendingTask({ task_description: "Replace the office switch" })

        await renderAt(`/approvals/tasks?record=${task.id}`)

        expect(await screen.findByPlaceholderText(/add evaluation remarks/i)).toBeInTheDocument()
    })
})
