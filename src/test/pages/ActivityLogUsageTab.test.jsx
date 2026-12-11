import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import { renderWithProviders } from "../support";
import SuperAdminActivityLogPage from "../../pages/super-admin/activity-log/index";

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

  it("shows the Usage tab to a Super Admin, with active people, pages and last time online", async () => {
    auth.user = { id: "p1", name: "Alice", isSuperAdmin: true, is_super_admin: true, is_hr: true };
    renderWithProviders(<SuperAdminActivityLogPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Usage" }));
    await waitFor(() => expect(screen.getByText("Active people per day")).toBeInTheDocument());
    expect(screen.getByText("Most used pages")).toBeInTheDocument();
    expect(screen.getByText("Last time online")).toBeInTheDocument();
    // Actions per module: a total per module, and a module with no actions still has its row.
    expect(await screen.findByText("Actions per module")).toBeInTheDocument();
    expect(await screen.findByText("7")).toBeInTheDocument();
    expect(screen.getByText("No actions")).toBeInTheDocument();
    expect(screen.getAllByText("Alice").length).toBeGreaterThan(0);
    // A person with no visits still shows.
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("No visits in the last 90 days")).toBeInTheDocument();
  });

  const openUsage = async () => {
    auth.user = { id: "p1", name: "Alice", isSuperAdmin: true, is_super_admin: true, is_hr: true };
    renderWithProviders(<SuperAdminActivityLogPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Usage" }));
    await screen.findByText("Active people per day");
  };

  it("lets a day be opened to read every name without hovering", async () => {
    await openUsage();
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
