import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import PersonPage from "./PersonPage";
import * as AuthContext from "../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";
import { pgrstError } from "@/test/db/schema";
import { sorCommissionView } from "@/test/stubs/sorCommissionView";

const dina = { id: "e-1", name: "Dina Owner", department: "Sales", accessRights: { sales: "full" } };
const boss = { id: "e-9", name: "Admin Boss", accessRights: { super_admin: "full" } };

const page = (overrides) => ({
  employee: { id: "e-1", name: "Dina Owner" },
  isMine: true,
  fullView: false,
  realized: [{ id: "o-1", sorCode: "SOR-001", projectTitle: "Ropes", clientName: "Acme", contractDate: "2026-02-10", parts: [{ role: "deal_owner", percent: 80 }], amount: 410.71, paid: 410.71 }],
  projected: [{ id: "o-2", sorCode: "SOR-002", projectTitle: "Nets", clientName: "Bravo", contractDate: null, parts: [{ department: "Operations", position: "Driver", percent: 100 }], amount: 821.43, paid: 821.43 }],
  unrated: [],
  releases: [{ id: "rel-1", kind: "may", year: 2026 }],
  ...overrides,
});

const card = {
  id: "rel-1", kind: "may", year: 2026, releasedOn: "2026-05-15", referenceNo: "CHK-1001",
  employee: { id: "e-1", name: "Dina Owner" }, isMine: true, total: 410.71, state: "waiting", canConfirm: true, history: [],
  lines: [{ lineId: "l-1", sorNo: "SOR-001", clientName: "Acme", projectTitle: "Ropes", parts: [{ role: "deal_owner", percent: 80 }], share: 410.71, cuts: [], amount: 410.71 }],
};

const summary = {
  start: "2025-10-01", end: "2026-03-31", isDefault: true, release: { kind: "may", year: 2026 },
  tasks: { count: 7, graded: 5, averageGrade: 4.2 },
  groupTasks: { count: 4, graded: 3, averageGrade: 3.5, onTime: 2, dueCount: 3, noDueDate: 1, noRecord: 0 },
};

function show({ user = dina, props = {}, data = page(), shown = card, employment } = {}) {
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user });
  const calls = stubCommissionRpc({ person: data, card: shown, taskSummary: summary, employment });
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <PersonPage {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return Object.assign(calls, { view });
}

beforeEach(() => vi.restoreAllMocks());

describe("the cuts on a release (#1908)", () => {
  it("shows what is left of an SOR and of the total, and nothing where nothing is cut", async () => {
    const cut = { paid: 308.03, settled: false, cuts: [{ key: "kpi", percent: 25, amount: 102.68, reason: "A score of 65." }] };
    const { view } = show({ data: page({ realized: [{ ...page().realized[0], paid: 308.03, cut }, { ...page().realized[0], id: "o-3", sorCode: "SOR-003", amount: 100, paid: 100 }] }) });
    expect(await screen.findByText("An estimate · ₱510.71 in all, ₱408.03 after cuts")).toBeInTheDocument();
    expect(screen.getByText("₱308.03 after cuts")).toHaveAttribute("title", "KPI Score 25%: less ₱102.68");
    expect(screen.getAllByText(/after cuts/)).toHaveLength(2);
    view.unmount();
    show();
    expect(await screen.findByText("An estimate · ₱410.71 in all")).toBeInTheDocument();
  });
});

describe("a Negligence Case decided after payment (#1910)", () => {
  it("says what the next release will take, and why", async () => {
    show({ data: page({ charges: [{ caseId: "c-1", opportunityId: "o-1", sorNo: "SOR-001", percent: 40, amount: 164.28, reason: "Major case, for Oct 3, 2026: Two crates fell." }] }) });
    expect(await screen.findByText("₱164.28 will be taken from your next release that has cuts, for a Negligence Case on SOR-001. Major case, for Oct 3, 2026: Two crates fell.")).toBeInTheDocument();
  });
});

describe("when an estimate is paid (#1902)", () => {
  it("says so on hover to everyone, and in words to someone who is not Regular", async () => {
    show({ employment: { status: "Probationary", regular: false } });
    expect(await screen.findByText("Your employment status is Probationary. Paid only if you are Regular when the release is approved.")).toBeInTheDocument();
    expect(screen.getAllByText("₱410.71").length).toBeGreaterThan(0);
  });

  it("only on hover for someone Regular", async () => {
    show();
    fireEvent.focus(await screen.findByText(/An estimate/));
    expect(await screen.findByText(/Paid only if you are Regular when the release is approved\./)).toBeInTheDocument();
    expect(screen.queryByText(/Your employment status/)).not.toBeInTheDocument();
  });

  it("names a blank status, about someone else", async () => {
    const calls = show({ user: boss, props: { employeeId: "e-1" }, data: page({ isMine: false, fullView: true }), employment: { status: null, regular: false } });
    expect(await screen.findByText("Their employment status is blank. Paid only if they are Regular when the release is approved.")).toBeInTheDocument();
    expect(calls.find((c) => c.name === "commission_person_employment").args).toEqual({ p_employee_id: "e-1" });
  });
});

describe("a normal employee's own page", () => {
  it("shows their shares, Realized then Projected", async () => {
    const calls = show();
    expect(await screen.findByRole("heading", { name: /^My\s*commission$/ })).toBeInTheDocument();
    const shares = within(await screen.findByRole("region", { name: "Commission Shares" }));
    expect(shares.getByText("SOR-001")).toBeInTheDocument();
    expect(shares.queryByText("SOR-002")).not.toBeInTheDocument();
    expect(shares.getAllByText("₱410.71").length).toBeGreaterThan(0);
    fireEvent.click(shares.getByRole("button", { name: "Projected" }));
    expect(shares.getByText("SOR-002")).toBeInTheDocument();
    expect(shares.getByText(/Operations: Driver 100%/)).toBeInTheDocument();
    expect(calls.find((c) => c.name === "commission_person").args).toEqual({});
  });

  it("adds up their department's total, and gives a head the way to their people", async () => {
    const row = page().realized[0];
    const departments = (isHead) => [{ name: "Sales", amount: 1000.5, ...(isHead ? { isHead } : {}) }];
    const rows = (isHead) => [{ ...row, departments: departments(isHead) }, { ...row, id: "o-3", sorCode: "SOR-003", departments: departments(isHead) }];
    const plain = { ...dina, accessRights: {} };
    const { unmount } = show({ user: plain, data: page({ realized: rows(false) }) }).view;
    expect(await screen.findByRole("region", { name: "Your department" })).toHaveTextContent("Sales total₱2,001.00");
    expect(screen.queryByText("All commissions")).not.toBeInTheDocument();
    expect(screen.getByText("Won projects")).toHaveAttribute("href", "/sors/commission?tab=projects");
    unmount();
    show({ user: plain, data: page({ realized: rows(true) }) });
    expect(await screen.findByText("All commissions")).toHaveAttribute("href", "/sors/commission?tab=pool");
  });

  it("has their release card with the confirm buttons, and no one to pick", async () => {
    const calls = show();
    fireEvent.click(await screen.findByRole("button", { name: "Received" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm Received" }));
    await waitFor(() => expect(calls.find((c) => c.name === "commission_confirm_receipt")?.args).toMatchObject({ p_release_id: "rel-1", p_received: true }));
    expect(screen.queryByRole("button", { name: /open a person/i })).not.toBeInTheDocument();
  });

  it("marks the release a notification points at", async () => {
    show({ props: { releaseId: "rel-1" } });
    expect(await screen.findByRole("region", { name: "May 2026 release" })).toBeInTheDocument();
    expect(screen.getByTestId("release-rel-1")).toHaveAttribute("aria-current", "true");
  });

  it("still opens a linked release they have no amount on", async () => {
    show({ props: { releaseId: "rel-1" }, data: page({ releases: [] }) });
    stubRpc("commission_release_card", () => {
      throw Object.assign(new Error(), { pgrst: { code: "P0002", message: "There is no amount for you on this Commission Release." } });
    });
    expect(await screen.findByText("There is no amount for you on this Commission Release.")).toBeInTheDocument();
  });

  it("has their KPI Score, asked for themselves", async () => {
    const calls = show();
    expect(await screen.findByRole("region", { name: "KPI Score" })).toBeInTheDocument();
    await waitFor(() => expect(calls.find((c) => c.name === "commission_kpi_score")?.args).toEqual({}));
  });

  it("summarises their tasks for the current release, and asks again for another period", async () => {
    const calls = show();
    const tasks = within(await screen.findByRole("region", { name: "Task summary" }));
    expect(await tasks.findByText("4.2")).toBeInTheDocument();
    expect(tasks.getByText("2 of 3")).toBeInTheDocument();
    expect(tasks.getByText(/1 with no due date/)).toBeInTheDocument();
    expect(tasks.getByText("Your average member grade")).toBeInTheDocument();
    expect(tasks.getByText(/May 2026/)).toBeInTheDocument();
    // Each date keeps a set width, so the two sit side by side on desktop and wrap on a phone.
    for (const label of ["From", "To"]) expect(tasks.getByLabelText(label).parentElement).toHaveClass("w-40");
    fireEvent.change(tasks.getByLabelText("From"), { target: { value: "2026-01-01" } });
    await waitFor(() =>
      expect(calls.filter((c) => c.name === "commission_task_summary").at(-1).args).toEqual({ p_start: "2026-01-01", p_end: "2026-03-31" }),
    );
  });
});

describe("a full viewer", () => {
  it("opens someone else's page by name, with a way to another person", async () => {
    const calls = show({ user: boss, props: { employeeId: "e-1" }, data: page({ isMine: false, fullView: true }), shown: { ...card, isMine: false, canConfirm: false } });
    expect(await screen.findByRole("heading", { name: /^Dina Owner.s\s*commission$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open a person/i })).toBeInTheDocument();
    expect(screen.getByText("My commission")).toHaveAttribute("href", "/sors/commission/mine");
    expect(await screen.findByText("Dina Owner's average member grade")).toBeInTheDocument();
    expect(calls.find((c) => c.name === "commission_person").args).toEqual({ p_employee_id: "e-1" });
    await waitFor(() => expect(calls.find((c) => c.name === "commission_release_card")?.args).toEqual({ p_release_id: "rel-1", p_employee_id: "e-1" }));
  });
});

describe("the way to the SOR (#1905)", () => {
  it("opens the same SOR window as the won projects, on its Commission view", async () => {
    const opened = vi.fn();
    window.addEventListener("OPEN_ENTITY_DETAILS", opened);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Open SOR-001" }));
    window.removeEventListener("OPEN_ENTITY_DETAILS", opened);
    expect(opened.mock.calls.map(([event]) => event.detail)).toEqual([{ id: "o-1", type: "OPPORTUNITY", view: "commission" }]);
    // The row's own zoom stays shut.
    expect(screen.queryByRole("region", { name: "How the commission is worked out" })).not.toBeInTheDocument();
  });
});

describe("how an amount came about (#1904)", () => {
  const open = async (user, viewer, props, data) => {
    const calls = show({ user, props, data });
    stubRpc("commission_sor_view", (args) => {
      calls.push({ name: "commission_sor_view", args });
      return sorCommissionView(viewer);
    });
    const row = await screen.findByRole("button", { name: /Acme/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(calls.some((c) => c.name === "commission_sor_view")).toBe(false);
    fireEvent.click(row);
    const zoom = await screen.findByRole("region", { name: "How the commission is worked out" });
    expect(calls.filter((c) => c.name === "commission_sor_view").map((c) => c.args)).toEqual([{ p_opportunity_id: "o-1" }]);
    return { zoom, row };
  };

  it("opens from the SOR's row, read only then, and starts on the viewer", async () => {
    const { zoom, row } = await open({ ...dina, id: "olga" }, "olga", {}, page({ employee: { id: "olga", name: "Olga Cruz" } }));
    expect(within(zoom).getByText("You would get ₱7,980.00.")).toBeInTheDocument();
    expect(within(zoom).getByText("PO date").parentElement).toHaveTextContent("May 4, 2027");
    fireEvent.click(row);
    expect(zoom).not.toBeInTheDocument();
  });

  it("starts on the person whose page a full viewer opened", async () => {
    const { zoom } = await open(boss, "full", { employeeId: "lena" }, page({ employee: { id: "lena", name: "Lena Torres" }, isMine: false, fullView: true }));
    expect(within(zoom).getByText("Lena Torres would get ₱1,496.25.")).toBeInTheDocument();
  });
});

describe("a refused page", () => {
  it.each([
    ["says why when the database refuses", pgrstError("42501", "You can see only your own commission."), true],
    ["offers a retry, without the technical words, when it did not load", pgrstError("XX000", "cache lookup failed"), false],
  ])("%s", async (_what, failure, refused) => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: dina });
    stubRpc("commission_person", () => {
      throw failure;
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <PersonPage employeeId="e-2" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Couldn't load this page")).toBeInTheDocument();
    expect(screen.queryAllByText("You can see only your own commission.")).toHaveLength(refused ? 1 : 0);
    expect(screen.queryAllByRole("button", { name: "Retry" })).toHaveLength(refused ? 0 : 1);
    expect(screen.queryByText(/cache lookup/)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Task summary" })).not.toBeInTheDocument();
  });
});
