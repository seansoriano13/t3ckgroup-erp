import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import toast from "react-hot-toast";
import BugReportsPage from "@/pages/bug-reports/index";
import { bugReportService } from "@/services/bugReportService";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubRpc } from "@/test/msw/server";
import { seedStorageObject } from "@/test/msw/storage";

const mockUser = vi.hoisted(() => ({ current: null }));

vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false }),
}));

const Where = () => <output data-testid="where">{useLocation().search}</output>;

function renderPage(entry = "/bug-reports") {
  return renderWithProviders(
    <MemoryRouter initialEntries={[entry]}>
      <BugReportsPage />
      <Where />
    </MemoryRouter>,
  );
}

// Bug Reports: the list the IT Team and Super Admins read (anyone else sees
// their own, as My Bug Reports). Open reports by default; Resolved ones behind
// the Resolved or All pill. Each report carries a thread of Notes.
describe("Bug Reports page", () => {
  let reader;
  let reporter;

  beforeEach(() => {
    reader = makeEmployee({ name: "Ian", accessRights: { bug_reports: "full" } });
    reporter = makeEmployee({ name: "Ana Reyes" });
    mockUser.current = reader;
  });

  function report(overrides = {}) {
    return db.seed("bug_reports", {
      reporter_id: reporter.id,
      description: "Save does nothing\nOn the task form",
      page_url: "/tasks",
      environment: "staging",
      ...overrides,
    });
  }

  it("lists open reports by their first line and hides resolved ones until asked", async () => {
    report();
    report({ description: "Old crash", resolved_at: new Date().toISOString(), resolved_by: reader.id });
    const user = setupUser();

    renderPage();

    expect(await screen.findByText("Save does nothing")).toBeInTheDocument();
    expect(screen.getByText("Ana Reyes")).toBeInTheDocument();
    expect(screen.queryByText("Old crash")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^Resolved/ }));
    expect(await screen.findByText("Old crash")).toBeInTheDocument();
  });

  it("opens a report with its full text and attachments, and ticks it Resolved", async () => {
    const r = report({
      attachments: [{ path: `${reporter.id}/a.png`, name: "shot.png", type: "image/png", bytes: 3 }],
    });
    seedStorageObject("bug-reports", `${reporter.id}/a.png`, { bytes: new Uint8Array([1]).buffer });
    const calls = [];
    stubRpc("set_bug_report_resolved", (args) => {
      calls.push(args);
      return null;
    });
    const user = setupUser();

    renderPage(`/bug-reports?record=${r.id}`);

    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText(/On the task form/)).toBeInTheDocument();
    expect(await within(sheet).findByAltText("shot.png")).toBeInTheDocument();

    await user.click(within(sheet).getByRole("button", { name: "Mark resolved" }));
    await waitFor(() => expect(calls).toEqual([{ p_id: r.id, p_resolved: true }]));
  });

  it("shows the thread on a report and sends a note", async () => {
    const r = report();
    db.seed("bug_report_notes", { report_id: r.id, author_id: reader.id, kind: "note", body: "Fixed, can you check?" });
    db.seed("bug_report_notes", { report_id: r.id, author_id: reporter.id, kind: "note", body: "Yes, works now" });
    const calls = [];
    stubRpc("add_bug_report_note", (args) => {
      calls.push(args);
      return "note-1";
    });
    const user = setupUser();

    renderPage(`/bug-reports?record=${r.id}`);

    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("Fixed, can you check?")).toBeInTheDocument();
    expect(within(sheet).getByText("Yes, works now")).toBeInTheDocument();

    await user.type(within(sheet).getByRole("textbox", { name: "Note" }), "  Thanks!  ");
    await user.click(within(sheet).getByRole("button", { name: "Send note" }));
    await waitFor(() => expect(calls).toEqual([{ p_report_id: r.id, p_body: "Thanks!" }]));
  });

  it("shows someone without the access right their own reports, to reply, but not Mark resolved", async () => {
    mockUser.current = reporter;
    const r = report();

    renderPage(`/bug-reports?record=${r.id}`);

    expect(await screen.findByText(/Bugs you reported with the bug button/)).toBeInTheDocument();
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByRole("textbox", { name: "Note" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Mark resolved" })).not.toBeInTheDocument();
  });
});

// #1305: a ?record= link to a report the person cannot open (gone, or someone
// else's) says so in Bug Reports words and clears the address, for readers and
// senders alike. A report they can see opens even when Resolved ones are hidden.
describe("Bug Reports links that cannot be opened", () => {
  const MISSING = "7c3252bf-0000-4000-8000-000000000001";
  const MESSAGE = "This bug report could not be found.";

  it("tells a reader a link to a missing report cannot be found, and clears the address", async () => {
    mockUser.current = makeEmployee({ name: "Ian", accessRights: { bug_reports: "full" } });
    const sender = makeEmployee({ name: "Ana Reyes" });
    db.seed("bug_reports", { reporter_id: sender.id, description: "Save does nothing", page_url: "/tasks", environment: "staging" });

    renderPage(`/bug-reports?record=${MISSING}`);

    await waitFor(() => expect(toast).toHaveBeenCalledWith(MESSAGE));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe(""));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalledWith("This request is not waiting on you any more.");
  });

  it("tells a sender a link to someone else's report cannot be found, and clears the address", async () => {
    const sender = makeEmployee({ name: "Ana Reyes" });
    const other = makeEmployee({ name: "Jade Cruz" });
    mockUser.current = sender;
    db.seed("bug_reports", { reporter_id: sender.id, description: "My own bug", page_url: "/tasks", environment: "staging" });
    const theirs = db.seed("bug_reports", { reporter_id: other.id, description: "Jade bug", page_url: "/tasks", environment: "staging" });
    // The test database has no row-level security: filter the list the way the
    // server does, so a sender only gets the reports they sent.
    const realList = bugReportService.list.bind(bugReportService);
    vi.spyOn(bugReportService, "list").mockImplementation(async () =>
      (await realList()).filter((r) => r.reporter_id === sender.id),
    );

    renderPage(`/bug-reports?record=${theirs.id}`);

    await waitFor(() => expect(toast).toHaveBeenCalledWith(MESSAGE));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe(""));
    expect(screen.getByText("My own bug")).toBeInTheDocument();
    expect(screen.queryByText("Jade bug")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("still opens a resolved report a person can see, with the Open pill picked", async () => {
    const reader = makeEmployee({ name: "Ian", accessRights: { bug_reports: "full" } });
    mockUser.current = reader;
    const sender = makeEmployee({ name: "Ana Reyes" });
    const resolved = db.seed("bug_reports", {
      reporter_id: sender.id,
      description: "Old crash",
      page_url: "/tasks",
      environment: "staging",
      resolved_at: new Date().toISOString(),
      resolved_by: reader.id,
    });

    renderPage(`/bug-reports?record=${resolved.id}`);

    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByRole("heading", { name: "Old crash" })).toBeInTheDocument();
    // The page behind the open sheet is hidden from the accessibility tree.
    expect(screen.getByRole("tab", { name: /^Open/, hidden: true })).toHaveAttribute("aria-selected", "true");
    expect(toast).not.toHaveBeenCalled();
    expect(screen.getByTestId("where").textContent).toBe(`?record=${resolved.id}`);
  });
});

describe("Bug Reports paging", () => {
  it("pages through reports with the shared pager", async () => {
    const reader = makeEmployee({ name: "Ian", accessRights: { bug_reports: "full" } });
    const reporter = makeEmployee({ name: "Ana Reyes" });
    mockUser.current = reader;
    for (let i = 0; i < 30; i++) {
      db.seed("bug_reports", {
        reporter_id: reporter.id,
        description: `Paged bug ${i}`,
        page_url: "/tasks",
        environment: "staging",
      });
    }
    const user = setupUser();

    renderPage();

    expect(await screen.findByText("Page 1 of 2")).toBeInTheDocument();
    expect(screen.getAllByText(/^Paged bug /)).toHaveLength(25);

    await user.click(screen.getByRole("button", { name: /next page/i }));

    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(screen.getAllByText(/^Paged bug /)).toHaveLength(5);
  });
});
