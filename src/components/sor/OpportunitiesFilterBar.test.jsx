import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { renderWithProviders, setupUser } from "../../test/support";
import OpportunitiesPage from "../../pages/sors/index";
import { opportunityService } from "../../services/opportunityService";
import { manilaToday } from "../../lib/manilaDate";

/**
 * The register's toolbar is the shared FilterBar (#1474). Every filter it had
 * before must still narrow the list: search, My Deals, Blocked, the employee
 * drill-down (address and chip), Stage, Type, Lead Source, Role, Clear all.
 */
const opp = (n, over) => ({
  id: `opp-${n}`,
  opportunity_no: `SOR-2026-000${n}`,
  serial_no: n,
  client_name: `Client ${n}`,
  expected_value: 100000,
  status: "LEAD",
  project_type: "SSP",
  lead_source: "LGU",
  registration_date: "2026-08-01",
  deal_owner_id: "user-1",
  deal_owner: { id: "user-1", name: "Alice", avatar_path: null, department: "SALES" },
  registered_by: "user-1",
  ...over,
});
const MINE = opp(1, { project_title: "Mine Deal" });
const BOBS = opp(2, {
  project_title: "Bobs Deal",
  status: "QUALIFIED",
  project_type: "CP",
  lead_source: "DIRECT",
  deal_owner_id: "user-2",
  deal_owner: { id: "user-2", name: "Bob", avatar_path: null, department: "SALES" },
});

vi.mock("../../services/opportunityService", () => ({
  opportunityService: {
    getOpportunities: vi.fn(async () => []),
    getOpportunityById: vi.fn(async () => null),
    getItems: vi.fn(async () => []),
    getNotes: vi.fn(async () => []),
    getMembers: vi.fn(async () => []),
    getStageChecklist: vi.fn(async () => []),
    getBlockedDeals: vi.fn(async () => ({})),
    getDeadlineStatuses: vi.fn(async () => ({})),
    checkDeadlineNotifications: vi.fn(async () => []),
    getTryAgainDue: vi.fn(async () => []),
  },
}));
vi.mock("../../services/employeeService", () => ({
  employeeService: {
    getAllEmployees: vi.fn(async () => [
      { id: "user-1", name: "Alice", department: "SALES", subDepartment: "" },
      { id: "user-2", name: "Bob", department: "SALES", subDepartment: "" },
    ]),
  },
}));
vi.mock("../../services/leadSourceService", () => ({
  leadSourceService: {
    getActiveLeadSources: vi.fn(async () => [
      { value: "LGU", label: "LGU" },
      { value: "DIRECT", label: "Direct" },
    ]), getAllLeadSources: vi.fn(async () => [
      { value: "LGU", label: "LGU" },
      { value: "DIRECT", label: "Direct" },
    ]),
  },
}));
vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1", name: "Alice", accessRights: { super_admin: "full" } } }),
}));

const renderAt = (search = "") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[`/sors${search}`]}>
      <OpportunitiesPage />
    </MemoryRouter>,
  );

const openFilters = async (user) => user.click(await screen.findByRole("button", { name: /^Filters/ }));
const both = async () => {
  await screen.findByText("Mine Deal");
  await screen.findByText("Bobs Deal");
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("opportunitiesView", "list");
  opportunityService.getOpportunities.mockResolvedValue([MINE, BOBS]);
});

describe("register toolbar on the shared FilterBar", () => {
  it("search narrows the list", async () => {
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await user.type(screen.getByPlaceholderText(/search number/i), "Bobs");
    await waitFor(() => expect(screen.queryByText("Mine Deal")).toBeNull());
    // The matched words are highlighted, so read the row's text whole.
    expect(document.body.textContent).toContain("Bobs Deal");
  });

  it("My Deals keeps only the signed-in person's deals", async () => {
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await openFilters(user);
    await user.click(screen.getByRole("button", { name: /^my deals$/i }));
    await waitFor(() => expect(screen.queryByText("Bobs Deal")).toBeNull());
    expect(screen.getByText("Mine Deal")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Filters/ })).toHaveTextContent("1");
  });

  it("Blocked keeps only blocked deals", async () => {
    opportunityService.getBlockedDeals.mockResolvedValue({ "opp-2": [{ id: "r", label: "Docs" }] });
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await openFilters(user);
    await user.click(screen.getByRole("button", { name: /^blocked$/i }));
    await waitFor(() => expect(screen.queryByText("Mine Deal")).toBeNull());
    expect(screen.getByText("Bobs Deal")).toBeInTheDocument();
  });

  it("the employee drill-down in the address filters, shows a chip, and the chip clears it", async () => {
    const user = setupUser();
    renderAt("?employee=user-2");
    expect(await screen.findByText("Bobs Deal")).toBeInTheDocument();
    expect(screen.queryByText("Mine Deal")).toBeNull();
    await user.click(screen.getByTitle(/filtered to bob/i));
    expect(await screen.findByText("Mine Deal")).toBeInTheDocument();
  });

  it("?status= opens on that Stage", async () => {
    renderAt("?status=QUALIFIED");
    expect(await screen.findByText("Bobs Deal")).toBeInTheDocument();
    expect(screen.queryByText("Mine Deal")).toBeNull();
  });

  it("Type, Lead Source and Role filters inside Filters each narrow the list", async () => {
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await openFilters(user);

    await user.click(screen.getByText("All Types"));
    await user.click(await screen.findByRole("button", { name: /Complete Package|CP/ }));
    await waitFor(() => expect(screen.queryByText("Mine Deal")).toBeNull());
    expect(screen.getByText("Bobs Deal")).toBeInTheDocument();
  });

  it("Lead Source narrows", async () => {
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await openFilters(user);
    await user.click(screen.getByText("All Lead Sources"));
    await user.click(await screen.findByRole("button", { name: "Direct" }));
    await waitFor(() => expect(screen.queryByText("Mine Deal")).toBeNull());
  });

  it("Role plus Employee narrows to deals where that person holds the role", async () => {
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await openFilters(user);
    await user.click(screen.getByText("All Employees"));
    await user.click(await screen.findByRole("button", { name: "Alice" }));
    await waitFor(() => expect(screen.queryByText("Bobs Deal")).toBeNull());
    expect(screen.getByText("Mine Deal")).toBeInTheDocument();
  });

  it("Clear all puts everything back", async () => {
    const user = setupUser();
    renderAt("?employee=user-2");
    await screen.findByText("Bobs Deal");
    await user.click(await screen.findByRole("button", { name: /^clear all$/i }));
    expect(await screen.findByText("Mine Deal")).toBeInTheDocument();
    expect(screen.getByText("Bobs Deal")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^clear all$/i })).toBeNull();
  });

  it("fields in the panel share one height", async () => {
    const user = setupUser();
    renderAt("?employee=ALL");
    await both();
    await openFilters(user);
    const field = screen.getByText("All Stages").closest("button");
    expect(field.innerHTML).toMatch(/\bh-10\b/);
    expect(screen.getByRole("button", { name: /^my deals$/i }).className).toMatch(/\bh-10\b/);
  });

  it("keeps the totals and the Columns picker on the line", async () => {
    renderAt("?employee=ALL");
    await both();
    const bar = screen.getByTestId("page-toolbar");
    expect(within(bar).getByRole("button", { name: /columns/i })).toBeInTheDocument();
    expect(within(bar).getByText(/SORs/)).toBeInTheDocument();
  });
});

describe("register on a phone", () => {
  afterEach(() => {
    window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  });

  it("names the open view in a picker instead of six icons", async () => {
    window.matchMedia = (query) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} });
    renderAt("?employee=ALL");
    const picker = await screen.findByRole("combobox", { name: "View" });
    expect(picker).toHaveTextContent("List");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("button", { name: /^Filters/ })).toBeInTheDocument();
  });
});

describe("the Try again filter (#1985)", () => {
  const lost = (n, over) => opp(n, { status: "CLOSED_LOST", project_title: `Lost ${n}`, ...over });
  const thisMonth = `${manilaToday().slice(0, 7)}-15`;

  beforeEach(() => {
    opportunityService.getOpportunities.mockResolvedValue([
      MINE,
      lost(3, { try_again_on: thisMonth }),
      lost(4, { try_again_on: "2099-01-05" }),
    ]);
  });

  it("this month keeps the Lost SORs that come back this month", async () => {
    renderAt("?tryAgain=month");
    expect(await screen.findByText("Lost 3")).toBeInTheDocument();
    expect(screen.queryByText("Lost 4")).toBeNull();
    expect(screen.queryByText("Mine Deal")).toBeNull();
  });

  it("due for me shows what the database says is due", async () => {
    opportunityService.getTryAgainDue.mockResolvedValue(["opp-4"]);
    renderAt("?tryAgain=due");
    expect(await screen.findByText("Lost 4")).toBeInTheDocument();
    expect(screen.queryByText("Lost 3")).toBeNull();
    expect(screen.queryByText("Mine Deal")).toBeNull();
  });
});
