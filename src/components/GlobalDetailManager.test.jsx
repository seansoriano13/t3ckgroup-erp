import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, act } from "@testing-library/react";
import { renderWithProviders } from "../test/support";
import { MemoryRouter, useLocation } from "react-router"
import toast from "react-hot-toast";
import GlobalDetailManager from "./GlobalDetailManager";
import { opportunityService } from "../services/opportunityService";
import { taskService } from "../services/taskService";
import { groupTaskService } from "../services/groupTaskService";

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const MOCK_OPP = {
  id: "22222222-2222-4222-8222-222222222222",
  opportunity_no: "SOR-2026-0001",
  serial_no: 1,
  sales_reference: "S01234",
  client_name: "Acme Corp",
  project_title: "Acme CCTV Rollout",
  expected_value: 500000,
  status: "LEAD",
  project_type: "SSP",
  lead_source: "LGU",
  registration_date: "2026-08-01",
  deal_owner_id: "user-1",
  deal_owner: { id: "user-1", name: "Alice", avatar_path: null, department: "SALES" },
  registered_by: "user-1",
};

vi.mock("../services/opportunityService", () => ({
  opportunityService: {
    getOpportunityById: vi.fn(async (id) => {
      if (id === "22222222-2222-4222-8222-222222222222") return MOCK_OPP;
      return null;
    }),
    // ADR 0021 / #297: GlobalDetailManager opens the SOR modal through this
    // now, not `getOpportunityById` directly — see the matching comment on
    // `getOpportunityForModal` in opportunityService.js.
    getOpportunityForModal: vi.fn(async (id) => {
      if (id !== "22222222-2222-4222-8222-222222222222") return { accessLevel: "none", opportunity: null };
      return { accessLevel: "full", opportunity: MOCK_OPP };
    }),
    getAccessLevel: vi.fn(async () => "full"),
    getLockedSummary: vi.fn(async () => null),
    getItems: vi.fn(async () => []),
    getNotes: vi.fn(async () => []),
    getStageChecklist: vi.fn(async () => []),
  },
}));

vi.mock("../services/taskService", () => ({
  taskService: {
    getTaskById: vi.fn(async () => null),
    getMyOpenTasksForOpportunity: vi.fn(async () => []),
  },
}));

vi.mock("../services/groupTaskService", () => ({
  groupTaskService: {
    getGroupTaskById: vi.fn(async () => null),
  },
}));

vi.mock("../services/employeeService", () => ({
  employeeService: {
    getAllEmployees: vi.fn(async () => []),
  },
}));

vi.mock("../services/leadSourceService", () => ({
  leadSourceService: {
    getActiveLeadSources: vi.fn(async () => []), getAllLeadSources: vi.fn(async () => []),
  },
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", name: "Alice", accessRights: { super_admin: "full" } },
  }),
}));

describe("GlobalDetailManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens OpportunityDetailsModal when OPEN_ENTITY_DETAILS is fired with type OPPORTUNITY", async () => {
    renderWithProviders(<MemoryRouter><GlobalDetailManager /></MemoryRouter>);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("OPEN_ENTITY_DETAILS", {
          detail: { id: "22222222-2222-4222-8222-222222222222", type: "OPPORTUNITY" },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText("Acme CCTV Rollout")).toBeInTheDocument();
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
  });

  it.each([
    ["an SOR", "sor", "Loading SOR", opportunityService, "getOpportunityForModal"],
    ["a Task", "task", "Loading Task", taskService, "getTaskById"],
    ["a Group Task", "group-task", "Loading Group Task", groupTaskService, "getGroupTaskById"],
  ])("opens %s window at once, still loading, and Close shuts it", async (_name, key, label, service, method) => {
    service[method].mockImplementationOnce(() => new Promise(() => {}));
    renderWithProviders(
      <MemoryRouter initialEntries={[`/?open=${key}:22222222-2222-4222-8222-222222222222`]}>
        <GlobalDetailManager />
      </MemoryRouter>
    );

    expect(await screen.findByRole("status", { name: label })).toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "Close window" }).click());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps one window from loading to loaded, so its entrance plays once", async () => {
    let land;
    opportunityService.getOpportunityForModal.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
    renderWithProviders(
      <MemoryRouter initialEntries={["/?open=sor:22222222-2222-4222-8222-222222222222"]}>
        <GlobalDetailManager />
      </MemoryRouter>
    );

    const loading = await screen.findByRole("dialog");
    await act(async () => land({ accessLevel: "full", opportunity: MOCK_OPP }));
    expect(await screen.findByText("Acme CCTV Rollout")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBe(loading);
  });

  it("says so and closes when an SOR cannot be read", async () => {
    opportunityService.getOpportunityForModal.mockRejectedValueOnce(new Error("Failed to fetch"));
    renderWithProviders(
      <MemoryRouter initialEntries={["/?open=sor:22222222-2222-4222-8222-222222222222"]}>
        <GlobalDetailManager />
      </MemoryRouter>
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Couldn't open this SOR"), expect.anything()));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens the SOR named in a copied link", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/?open=sor:22222222-2222-4222-8222-222222222222"]}>
        <GlobalDetailManager />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Acme CCTV Rollout")).toBeInTheDocument();
    });
  });

  it("opens the SOR on the tab its link names, and a tab change rewrites the address", async () => {
    const Probe = () => <output data-testid="search">{useLocation().search}</output>;
    renderWithProviders(
      <MemoryRouter initialEntries={["/?open=sor:22222222-2222-4222-8222-222222222222&view=pms"]}>
        <GlobalDetailManager />
        <Probe />
      </MemoryRouter>
    );

    const pms = await screen.findByRole("button", { name: "PMS" });
    await waitFor(() => expect(pms).toHaveAttribute("aria-current", "page"));
    act(() => screen.getByRole("button", { name: "Summary" }).click());
    await waitFor(() => expect(screen.getByTestId("search")).toHaveTextContent(/^\?open=sor%3A22222222-2222-4222-8222-222222222222$/));
  });

  it("falls back to the Summary and corrects the address for a tab it does not have", async () => {
    const Probe = () => <output data-testid="search">{useLocation().search}</output>;
    renderWithProviders(
      <MemoryRouter initialEntries={["/?open=sor:22222222-2222-4222-8222-222222222222&view=nonsense"]}>
        <GlobalDetailManager />
        <Probe />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId("search")).toHaveTextContent(/^\?open=sor%3A22222222-2222-4222-8222-222222222222$/));
    expect(await screen.findByRole("button", { name: "PMS" })).not.toHaveAttribute("aria-current", "page");
  });

  it("says so when a linked task can't be opened", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/?open=task:gone"]}>
        <GlobalDetailManager />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/have access to this record/i), expect.anything());
    });
  });

  it("opens Quick View, not the full modal, when OPEN_ENTITY_DETAILS is fired with type OPPORTUNITY_QUICK_VIEW", async () => {
    renderWithProviders(<MemoryRouter><GlobalDetailManager /></MemoryRouter>);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("OPEN_ENTITY_DETAILS", {
          detail: { id: "22222222-2222-4222-8222-222222222222", type: "OPPORTUNITY_QUICK_VIEW" },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText("S01234")).toBeInTheDocument();
      expect(screen.getByText("Acme CCTV Rollout")).toBeInTheDocument();
    });
    // The full modal's expected-value field never renders in Quick View.
    expect(screen.queryByText("500000")).not.toBeInTheDocument();

    screen.getByRole("button", { name: "View Full Details" }).click();

    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
  });
});
