import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import { renderWithProviders } from "../support";
import SuperAdminActivityLogPage from "../../pages/super-admin/activity-log/index";
import { addDays } from "date-fns";
import { manilaDate, parseManilaDate } from "../../lib/manilaDate";

const auth = vi.hoisted(() => ({ user: null }));

vi.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("../../services/tasks/taskActivityService", () => ({
  taskActivityService: { getRecentTaskActivity: vi.fn(async () => []) },
}));
vi.mock("../../services/groupTaskActivityService", () => ({
  groupTaskActivityService: {
    getRecentGroupActivity: vi.fn(async () => []),
    subscribeToAllActivity: vi.fn(() => ({})),
    unsubscribeFromActivity: vi.fn(),
  },
}));
vi.mock("../../services/systemAuditLogService", () => ({
  ENTITY_TYPE_LABELS: {},
  HR_ENTITY_TYPES: [],
  entityTypeLabel: (c) => String(c ?? ""),
  systemAuditLogService: {
    getRecentHrActivity: vi.fn(async () => []),
    getRecentSystemActivity: vi.fn(async () => []),
    subscribeToAllActivity: vi.fn(() => ({})),
    unsubscribeFromActivity: vi.fn(),
  },
}));
vi.mock("../../services/opportunityService", () => ({ opportunityService: { getOpportunities: vi.fn(async () => []) } }));
vi.mock("../../services/employeeService", () => ({ employeeService: { getAllEmployees: vi.fn(async () => []) } }));
vi.mock("../../services/usageService", () => ({
  usageService: {
    getUsageOverview: vi.fn(async () => ({
      days: [{ day: "2026-12-10", people: 1, person_ids: ["p1"] }],
      pages: [{ page: "IPAS", visits: 4, people: 1 }],
      people: [
        { id: "p1", name: "Alice", department: "SALES", last_online: "2026-12-10T02:00:00Z", visits: 4, days: 1 },
        { id: "p2", name: "Bob", department: "SALES", last_online: null, visits: 0, days: 0 },
      ],
    })),
    getModuleActions: vi.fn(async () => ({
      modules: ["Tasks", "IPAS"],
      counts: [
        { module: "Tasks", day: "2026-12-10", actions: 5 },
        { module: "Tasks", day: "2026-12-09", actions: 2 },
      ],
    })),
  },
}));

describe("Activity Log Usage tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the Usage tab to a Super Admin, with headline numbers, charts and the tables behind them", async () => {
    auth.user = { id: "p1", name: "Alice", isSuperAdmin: true, is_super_admin: true, is_hr: true };
    renderWithProviders(<SuperAdminActivityLogPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Usage" }));
    await waitFor(() => expect(screen.getByText("Overview")).toBeInTheDocument());
    // Headline: one of two people active, and the stats beside it.
    expect(screen.getByText("Active people")).toBeInTheDocument();
    expect(screen.getByText("50% of 2 people opened the app")).toBeInTheDocument();
    // "Weekly active" needs 7 days in the overview; this one has a single day (see usageStats.test.js).
    for (const label of ["Daily average", "Stickiness", "Page visits", "Visits per person", "Not active"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText("Most used pages")).toBeInTheDocument();
    expect(screen.getByText("Busiest days of the week")).toBeInTheDocument();
    expect(screen.getByText("Use by department")).toBeInTheDocument();
    expect(screen.getByText("How often people came")).toBeInTheDocument();
    expect(screen.getByText("Active people per day")).toBeInTheDocument();
    // Actions per module: a total per module, ranked, and a module with no actions still has its row.
    expect(await screen.findByText("Actions per module")).toBeInTheDocument();
    expect(screen.getByText("— 7 in all")).toBeInTheDocument();
    // IPAS is both a most used page and a module.
    expect(screen.getAllByText("IPAS").length).toBe(2);
    // Who used the app: a person with no visits still shows.
    expect(screen.getByText("Who used the app")).toBeInTheDocument();
    expect(screen.getAllByText("Alice").length).toBeGreaterThan(0);
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("No visits in the last 90 days")).toBeInTheDocument();
  });

  const openUsage = async () => {
    auth.user = { id: "p1", name: "Alice", isSuperAdmin: true, is_super_admin: true, is_hr: true };
    renderWithProviders(<SuperAdminActivityLogPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Usage" }));
    await screen.findByText("Overview");
  };

  it("compares with the days before when the database still has them", async () => {
    const { usageService } = await import("../../services/usageService");
    const original = usageService.getUsageOverview.getMockImplementation();
    let currentFrom = null;
    usageService.getUsageOverview.mockImplementation(async ({ from }) => {
      currentFrom ??= from;
      return from === currentFrom
        ? {
            days: [{ day: "2026-12-10", people: 2, person_ids: ["p1", "p2"] }],
            pages: [{ page: "IPAS", visits: 8, people: 2 }],
            people: [
              { id: "p1", name: "Alice", department: "SALES", last_online: "2026-12-10T02:00:00Z", visits: 6, days: 1 },
              { id: "p2", name: "Bob", department: "SALES", last_online: "2026-12-10T02:00:00Z", visits: 2, days: 1 },
            ],
          }
        : {
            days: [{ day: "2026-11-01", people: 1, person_ids: ["p1"] }],
            pages: [{ page: "IPAS", visits: 4, people: 1 }],
            people: [
              { id: "p1", name: "Alice", department: "SALES", last_online: "2026-11-01T02:00:00Z", visits: 4, days: 1 },
              { id: "p2", name: "Bob", department: "SALES", last_online: null, visits: 0, days: 0 },
            ],
          };
    });
    try {
      await openUsage();
      // Two reads: the range, then the 30 days before it.
      await waitFor(() => expect(usageService.getUsageOverview).toHaveBeenCalledTimes(2));
      // Active people 1 -> 2 and page visits 4 -> 8: both up 100%.
      expect((await screen.findAllByText("Up 100%")).length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText("vs the 30 days before").length).toBeGreaterThan(0);
    } finally {
      usageService.getUsageOverview.mockImplementation(original);
    }
  });

  it("does not compare a range whose days before are already deleted", async () => {
    const { usageService } = await import("../../services/usageService");
    await openUsage();
    await waitFor(() => expect(usageService.getUsageOverview).toHaveBeenCalledTimes(2));
    const { to } = usageService.getUsageOverview.mock.calls[0][0];
    // 60 days: the 60 before reach back 120 days, past the 90 the database keeps.
    fireEvent.change(screen.getByLabelText("From"), { target: { value: manilaDate(addDays(parseManilaDate(to), -59)) } });
    expect(await screen.findByText(/Too far back to compare/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/vs the \d+ days before/)).not.toBeInTheDocument());
  });

  it("lets a day be opened to read every name without hovering", async () => {
    await openUsage();
    fireEvent.click(screen.getByRole("button", { name: "Show the daily list" }));
    const toggle = screen.getByRole("button", { name: /Show everyone active on/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: /Hide everyone active on/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("reads a picked range, and explains one that cannot be used while keeping the last good one", async () => {
    const { usageService } = await import("../../services/usageService");
    await openUsage();
    const from = screen.getByLabelText("From");
    const to = screen.getByLabelText("To");
    expect(from).toHaveAttribute("max", to.getAttribute("max"));

    fireEvent.change(from, { target: { value: "2026-01-01" } });
    fireEvent.change(to, { target: { value: "2026-01-05" } });
    await waitFor(() => expect(usageService.getUsageOverview).toHaveBeenLastCalledWith({ from: "2026-01-01", to: "2026-01-05" }));

    const calls = usageService.getUsageOverview.mock.calls.length;
    fireEvent.change(to, { target: { value: "2025-12-01" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("The first day must be on or before the last day.");
    fireEvent.change(to, { target: { value: "2026-12-31" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/longer|Future/);
    expect(usageService.getUsageOverview.mock.calls.length).toBe(calls);

    fireEvent.change(from, { target: { value: "2026-01-01" } });
    fireEvent.change(to, { target: { value: "2026-04-30" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Pick up to 90 days.");
    fireEvent.change(to, { target: { value: "" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Pick both a first and a last day.");
  });

  it("does not show the Usage tab to anyone else", async () => {
    auth.user = { id: "h1", name: "Hana", isSuperAdmin: false, is_super_admin: false, is_hr: true };
    renderWithProviders(<SuperAdminActivityLogPage />);
    await screen.findByRole("tab", { name: "HR Logs" });
    expect(screen.queryByRole("tab", { name: "Usage" })).not.toBeInTheDocument();
  });
});
