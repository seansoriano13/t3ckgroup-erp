import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import CommissionDashboardView from "./CommissionDashboardView";
import { commissionService } from "../../services/commissionService";
import * as AuthContext from "../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";

vi.mock("../../services/commissionComputationService", () => ({
  commissionComputationService: {
    getDepartments: vi.fn(async () => [{ key: "operations", name: "Operations", percent: 25, positions: [{ id: "p-ops", name: "Warehouse Personnel", percent: 60 }] }]),
  },
}));

const mockNavigate = vi.fn();
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => mockNavigate,
}));

vi.mock("../../services/commissionService", () => ({
  commissionService: {
    getCommissionDashboardData: vi.fn(),
    listRateHistory: vi.fn(),
    getSplitsForProjectType: vi.fn(),
    isSalesDirector: vi.fn(),
    saveSplitsForProjectType: vi.fn(),
    getDepartments: vi.fn(),
    getPositions: vi.fn(),
    createRate: vi.fn(),
    saveDepartmentAllocations: vi.fn(),
    savePositionAllocations: vi.fn(),
    getReleaseReadiness: vi.fn(),
    getSorReleaseConditions: vi.fn(),
    getReleases: vi.fn(),
    getWonProjects: vi.fn(async () => ({ fullView: false, total: 0, rows: [] })),
  },
}));

function renderView({ path = "/sors/commission?tab=pool", state } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[{ pathname: path.split("?")[0], search: path.includes("?") ? `?${path.split("?")[1]}` : "", state }]}>
        <Routes>
          <Route path="/sors/commission" element={<CommissionDashboardView />} />
          <Route path="/sors/commission/mine" element={<p>Own commission page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const asUser = (user) => vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user });
const superAdmin = { id: "user-admin", accessRights: { super_admin: "full" }, name: "Admin Boss" };
const aliceUser = { id: "user-alice", name: "Alice Rep", is_head: false, department: "Sales" };

const alice = { id: "user-alice", name: "Alice Rep", avatarPath: null };
const bob = { id: "user-bob", name: "Bob Rep", avatarPath: null };

function deal(overrides) {
  return {
    status: "AWARDED",
    projectType: "SSP",
    contractDate: "2026-02-10",
    createdAt: "2026-01-15",
    contractValue: 1000000,
    rates: { vatPercent: 12, withholdingPercent: 8, poolPercent: 1 },
    commissionableRevenue: 821428.57,
    commissionPool: 8214.29,
    salesShareAmount: 4107.14,
    unattributedSalesAmount: 0,
    salesRoleShares: [{ role: "deal_owner", employee: alice, amount: 4107.14, percent: 100 }],
    participants: { dealOwner: alice, support1: null, support2: null, salesDirector: null },
    ...overrides,
  };
}

const alpha = deal({ id: "opp-1", opportunityNo: "SOR-001", projectTitle: "Alpha Corp Solution", clientName: "Alpha Corp" });
const beta = deal({
  id: "opp-2",
  opportunityNo: "SOR-002",
  projectTitle: "Beta Corp Rollout",
  clientName: "Beta Corp",
  status: "CLOSED_WON",
  projectType: "CP",
  contractDate: "2026-03-01",
  contractValue: 2000000,
  commissionableRevenue: 1642857.14,
  commissionPool: 16428.57,
  salesShareAmount: 8214.29,
  salesRoleShares: [
    { role: "deal_owner", employee: bob, amount: 4928.57, percent: 60 },
    { role: "supporting_salesperson", employee: alice, amount: 3285.71, percent: 40 },
  ],
  participants: { dealOwner: bob, support1: alice, support2: null, salesDirector: null },
});

const dashboardData = (dealLedger = [alpha, beta]) => ({
  fullView: true,
  totalDealsCount: dealLedger.length,
  wonDealsCount: dealLedger.length,
  totalCommissionableRevenue: 2464285.71,
  totalCommissionPool: 24642.86,
  salesDeptTotal: 12321.43,
  departmentTotals: [
    { name: "Sales", allocationPercent: 50, amount: 12321.43, isSales: true },
    { name: "Operations", allocationPercent: 25, amount: 6160.71, isSales: false },
    { name: "Administration", allocationPercent: 15, amount: 3696.43, isSales: false },
    { name: "Human Resources", allocationPercent: 5, amount: 1232.14, isSales: false },
    { name: "Finance & Accounting", allocationPercent: 5, amount: 1232.14, isSales: false },
  ],
  salesEmployees: [
    { employeeId: "user-alice", name: "Alice Rep", avatarPath: null, wonDealsCount: 2, totalDealsCount: 2, totalCommissionShare: 9035.71, roleBreakdown: { deal_owner: 4107.14, supporting_salesperson: 4928.57, sales_director: 0 } },
    { employeeId: "user-bob", name: "Bob Rep", avatarPath: null, wonDealsCount: 1, totalDealsCount: 1, totalCommissionShare: 3285.71, roleBreakdown: { deal_owner: 3285.71, supporting_salesperson: 0, sales_director: 0 } },
  ],
  dealLedger,
});

/**
 * What the database serves Alice in the normal view (ADR 0065): her own amounts and the percentages
 * (her department's total is added by the test that shows it).
 * Every other amount is an absent key.
 */
const ownShare = (share) => (share.employee.id === alice.id ? share : { role: share.role, employee: share.employee, percent: share.percent });
function aliceData() {
  const full = dashboardData();
  return {
    fullView: false,
    totalDealsCount: 2,
    wonDealsCount: 2,
    departmentTotals: full.departmentTotals.map((d) => ({ name: d.name, allocationPercent: d.allocationPercent, isSales: d.isSales })),
    salesEmployees: [{ employeeId: alice.id, name: alice.name, avatarPath: null, wonDealsCount: 2, totalDealsCount: 2, totalCommissionShare: 7392.85 }],
    dealLedger: full.dealLedger.map((d) => {
      const rest = { ...d, salesRoleShares: d.salesRoleShares.map(ownShare) };
      for (const key of ["contractValue", "commissionableRevenue", "commissionPool", "salesShareAmount", "unattributedSalesAmount"]) delete rest[key];
      return rest;
    }),
    unratedDeals: [],
  };
}

const SPLITS = {
  SSP: [{ shareRole: "deal_owner", percent: 80 }, { shareRole: "sales_director", percent: 20 }],
  CP: [{ shareRole: "deal_owner", percent: 60 }, { shareRole: "supporting_salesperson", percent: 20 }, { shareRole: "sales_director", percent: 20 }],
  STRATEGIC: [{ shareRole: "deal_owner", percent: 40 }, { shareRole: "closing_salesperson", percent: 20 }, { shareRole: "supporting_salesperson", percent: 20 }, { shareRole: "sales_director", percent: 20 }],
};

const DEPARTMENTS = [
  { id: "d-sales", key: "sales", name: "Sales", allocationPercent: 50 },
  { id: "d-ops", key: "operations", name: "Operations", allocationPercent: 25 },
  { id: "d-admin", key: "administration", name: "Administration", allocationPercent: 15 },
  { id: "d-hr", key: "human_resources", name: "Human Resources", allocationPercent: 5 },
  { id: "d-fin", key: "finance", name: "Finance & Accounting", allocationPercent: 5 },
];
const OPS_POSITIONS = [
  { id: "p-1", name: "Operations Manager", allocationPercent: 60 },
  { id: "p-2", name: "Department Reserve Fund", allocationPercent: 40 },
];

describe("CommissionDashboardView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commissionService.getDepartments.mockResolvedValue(DEPARTMENTS);
    commissionService.getPositions.mockImplementation((id) => Promise.resolve(id === "d-ops" ? OPS_POSITIONS : []));
    commissionService.getCommissionDashboardData.mockResolvedValue(dashboardData());
    commissionService.listRateHistory.mockResolvedValue([
      { id: "r-pool-new", rate_type: "POOL", percent: 2, effective_from: "2999-01-01" },
      { id: "r-vat", rate_type: "VAT", percent: 12, effective_from: "2020-01-01" },
      { id: "r-wht", rate_type: "WITHHOLDING", percent: 8, effective_from: "2020-01-01" },
      { id: "r-pool", rate_type: "POOL", percent: 1, effective_from: "2020-01-01" },
    ]);
    commissionService.getSplitsForProjectType.mockImplementation((pt) => Promise.resolve(SPLITS[pt]));
    commissionService.isSalesDirector.mockResolvedValue(false);
  });

  describe("on PageShell (Report page)", () => {
    it("puts the time range in the header and the tabs in the tabs slot", async () => {
      asUser(superAdmin);
      renderView();

      const header = (await screen.findByRole("heading", { name: "Commission" })).closest("div.border-b");
      expect(within(header).getByRole("combobox", { name: /period/i })).toBeInTheDocument();
      expect(within(screen.getByTestId("page-tabs")).getByRole("tab", { name: "Formula" })).toBeInTheDocument();
    });

    it("shows the headline figure without a gradient card", async () => {
      asUser(superAdmin);
      const { container } = renderView();

      await screen.findByText("₱24,642.86");
      expect(container.innerHTML).not.toMatch(/bg-linear|bg-gradient|from-|blur-/);
    });
  });

  describe("Pool tab", () => {
    it("shows the pool, the Sales fund and the CSV export to Finance & Accounting / Super Admin", async () => {
      asUser(superAdmin);
      renderView();

      expect(await screen.findByText("₱24,642.86")).toBeInTheDocument();
      expect(screen.getByText("₱12,321.43")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Export CSV/i })).toBeInTheDocument();
    });

    it("shows a standard sales rep their own amounts, and no one else's", async () => {
      commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
      asUser(aliceUser);
      renderView();

      await screen.findByText("SOR-001");
      expect(screen.getByText("You see your own amounts and your department's total.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Export CSV/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "Contract Value" })).not.toBeInTheDocument();
      expect(screen.getByRole("columnheader", { name: "Your commission" })).toBeInTheDocument();
      expect(screen.getByText("₱4,107.14")).toBeInTheDocument();
      expect(screen.getByText("₱3,285.71")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("tab", { name: /People/ }));
      expect(screen.getByText("₱7,392.85")).toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: /Share of the Sales fund/ })).not.toBeInTheDocument();
    });

    it("shows a normal viewer no SOR value or Commission Pool in the receipt", async () => {
      commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
      asUser(aliceUser);
      renderView({ path: "/sors/commission?record=opp-2" });

      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent("₱3,285.71");
      expect(dialog).not.toHaveTextContent(/₱(2,000,000|2\.00M|16,4|16\.4k|4,928)/);
      expect(within(dialog).getByText(/Deal Owner · 60%/)).toBeInTheDocument();
    });

    it("leaves out the pool chart for someone who cannot see amounts (#1420)", async () => {
      commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
      asUser(aliceUser);
      const { container } = renderView();

      await screen.findByText("SOR-001");
      expect(container.querySelector(".recharts-responsive-container")).toBeNull();
    });

    it("masks the Sales fund for anyone without the full view, a head included", async () => {
      commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
      asUser({ id: "user-dir", name: "Dina Director", is_head: true, department: "Sales" });
      renderView();

      const label = await screen.findByText("Sales fund");
      expect(label.parentElement).toHaveTextContent("••••••");
    });

    it("shows someone their department's total, and says nothing of heading it", async () => {
      const data = aliceData();
      const total = (d, amount) => ({ ...d, ...(d.isSales ? { amount } : {}) });
      data.departmentTotals = data.departmentTotals.map((d) => total(d, 12321.43));
      data.dealLedger = data.dealLedger.map((d) => ({ ...d, departmentShares: [total({ name: "Sales", allocationPercent: 50, isSales: true }, 6160.72), { name: "Operations", allocationPercent: 25, isSales: false }] }));
      commissionService.getCommissionDashboardData.mockResolvedValue(data);
      asUser(aliceUser);
      renderView();

      expect((await screen.findByText("Sales total")).parentElement).toHaveTextContent("₱12,321.43");
      expect(screen.queryByText("Sales fund")).not.toBeInTheDocument();
      expect(screen.getByRole("columnheader", { name: "Your department" })).toBeInTheDocument();
      expect(screen.getAllByText("₱6,160.72")).toHaveLength(2);
      expect(screen.queryByText(/You head/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByText("SOR-001"));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("region", { name: "Your department" })).toHaveTextContent("Sales total₱6,160.72");
    });

    it("shows a head each of their people", async () => {
      const data = aliceData();
      data.departmentTotals = data.departmentTotals.map((d) => (d.name === "Operations" ? { ...d, amount: 6160.71, isHead: true } : d));
      data.salesEmployees = [...data.salesEmployees, { employeeId: "user-pat", name: "Pat Packer", avatarPath: null, wonDealsCount: 1, totalDealsCount: 1, totalCommissionShare: 432.1 }];
      data.dealLedger = data.dealLedger.map((d) => ({
        ...d,
        departmentShares: [{ name: "Operations", allocationPercent: 25, isSales: false, amount: 3080.36, isHead: true }],
        teamShares: [{ department: "Operations", position: "Packer", percent: 100, employee: { id: "user-pat", name: "Pat Packer" }, amount: 216.05 }],
      }));
      commissionService.getCommissionDashboardData.mockResolvedValue(data);
      asUser(aliceUser);
      renderView();

      expect(await screen.findByText("You head Operations, so you also see each person there.")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("tab", { name: /People 2/ }));
      expect(screen.getByText("₱432.10")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("tab", { name: /SORs/ }));
      fireEvent.click(screen.getByText("SOR-001"));
      const people = within(await screen.findByRole("list", { name: "People in Operations" }));
      expect(people.getByText("Pat Packer")).toBeInTheDocument();
      expect(people.getByText("₱216.05")).toBeInTheDocument();
    });

    it("offers the Computation tab to the full view only; everyone else tries the formula instead", async () => {
      commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
      asUser(aliceUser);
      const { unmount } = renderView({ path: "/sors/commission?tab=formula" });
      await screen.findByLabelText("Contract value");
      expect(screen.queryByRole("tab", { name: /^Computation/ })).not.toBeInTheDocument();
      unmount();

      commissionService.getCommissionDashboardData.mockResolvedValue(dashboardData());
      for (const user of [superAdmin, { ...aliceUser, isCommissionManagement: true }, { ...aliceUser, isCommissionFinalApprover: true }, { ...aliceUser, accessRights: { finance: "full" } }]) {
        asUser(user);
        const view = renderView({ path: "/sors/commission?tab=formula" });
        await screen.findByText("Split rules");
        expect(screen.getByRole("tab", { name: /^Computation/ })).toBeInTheDocument();
        expect(screen.queryByText("Try it")).not.toBeInTheDocument();
        view.unmount();
      }
      asUser({ ...aliceUser, accessRights: { finance: "view" } });
      renderView({ path: "/sors/commission?tab=formula" });
      await screen.findByText("Split rules");
      expect(screen.queryByRole("tab", { name: /^Computation/ })).not.toBeInTheDocument();
    });

    it("filters SORs by search", async () => {
      asUser(superAdmin);
      renderView();

      await screen.findByText("SOR-001");
      fireEvent.change(screen.getByPlaceholderText(/Search SORs/i), { target: { value: "Beta" } });

      expect(screen.queryByText("SOR-001")).not.toBeInTheDocument();
      expect(screen.getByText("SOR-002")).toBeInTheDocument();
    });

    it("pages the SOR list ten at a time", async () => {
      const many = Array.from({ length: 12 }, (_, i) => deal({ id: `opp-${i}`, opportunityNo: `SOR-1${String(i).padStart(2, "0")}`, clientName: `Client ${i}` }));
      commissionService.getCommissionDashboardData.mockResolvedValue(dashboardData(many));
      asUser(superAdmin);
      renderView();

      await screen.findByText("SOR-100");
      expect(screen.getByText("1–10")).toBeInTheDocument();
      expect(screen.queryByText("SOR-111")).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(screen.getByText("11–12")).toBeInTheDocument();
      expect(screen.getByText("SOR-111")).toBeInTheDocument();
    });

    it("shows each SOR's own number and project when one company has several", async () => {
      const four = [1, 2, 3, 4].map((n) => deal({ id: `same-${n}`, opportunityNo: null, sorCode: `SOR-90${n}`, projectTitle: `Same Co Project ${n}`, clientName: "Same Co" }));
      commissionService.getCommissionDashboardData.mockResolvedValue(dashboardData(four));
      asUser(superAdmin);
      renderView();

      for (const n of [1, 2, 3, 4]) {
        expect(await screen.findByText(`SOR-90${n}`)).toBeInTheDocument();
        expect(screen.getByText(`Same Co Project ${n}`)).toBeInTheDocument();
      }
    });

    it("downloads the ledger as CSV", async () => {
      const createObjectURL = vi.fn().mockReturnValue("blob:mock-url");
      global.URL.createObjectURL = createObjectURL;
      global.URL.revokeObjectURL = vi.fn();
      asUser(superAdmin);
      renderView();

      fireEvent.click(await screen.findByRole("button", { name: /Export CSV/i }));
      expect(createObjectURL).toHaveBeenCalled();
    });

    it("refetches for the Projected scope", async () => {
      asUser(superAdmin);
      renderView();

      fireEvent.click(await screen.findByRole("button", { name: "Projected" }));
      await waitFor(() => {
        expect(commissionService.getCommissionDashboardData).toHaveBeenCalledWith(expect.objectContaining({ scope: "FORECAST" }));
      });
    });

    it("opens a SOR's receipt from its row, and the receipt opens the SOR", async () => {
      asUser(superAdmin);
      renderView();

      fireEvent.click((await screen.findByText("SOR-002")).closest("tr"));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("Beta Corp")).toBeInTheDocument();
      expect(within(dialog).getByText("How the pool is worked out")).toBeInTheDocument();
      expect(within(dialog).getByText("Bob Rep")).toBeInTheDocument();

      fireEvent.click(within(dialog).getByRole("button", { name: /Open SOR/ }));
      expect(mockNavigate).toHaveBeenCalledWith("/sors?open=sor:opp-2");
    });

    it("opens the linked SOR's receipt when arriving from a SOR", async () => {
      asUser(superAdmin);
      renderView({ path: "/sors/commission?record=opp-1" });

      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("Alpha Corp")).toBeInTheDocument();
    });

    it("sends a person's row to the SOR Register filtered to them, without the full view", async () => {
      asUser(aliceUser);
      commissionService.getCommissionDashboardData.mockResolvedValue({ ...dashboardData(), fullView: false });
      renderView();

      await screen.findByText("SOR-001");
      fireEvent.click(screen.getByRole("tab", { name: /People/ }));
      fireEvent.click(screen.getByText("Alice Rep").closest("tr"));
      expect(mockNavigate).toHaveBeenCalledWith("/sors?employee=user-alice");
    });
  });

  describe("Scores tab", () => {
    it("is there for whoever the database lets list scores, and opens from its link", async () => {
      asUser(aliceUser);
      const cycles = [{ start: "2026-10-01", end: "2027-03-31" }];
      stubCommissionRpc({ kpiAccess: "people", kpiScores: { cycleStart: "2026-10-01", cycleEnd: "2027-03-31", cycles, cutsFrom: "2027-04-01", level: "people", people: [] } });
      const { unmount } = renderView();
      expect(await screen.findByRole("tab", { name: /Scores/ })).toBeInTheDocument();
      unmount();
      renderView({ path: "/sors/commission?tab=scores" });
      expect(await screen.findByRole("region", { name: "KPI Scores" })).toHaveTextContent("Your people. Shown only. Scores count for commission in cycles that start on or after Apr 1, 2027.");
    });

    it("is not there for anyone else", async () => {
      asUser(aliceUser);
      stubCommissionRpc({ kpiAccess: null });
      renderView();
      await screen.findByText("SOR-001");
      expect(screen.queryByRole("tab", { name: /Scores/ })).not.toBeInTheDocument();
    });
  });

  describe("Formula tab", () => {
    // The first Operations row is the one under Department Allocations; the Negligence rates (#1910) have one too.
    it("shows the rates, the departments and each Project Type's split", async () => {
      asUser(aliceUser);
      renderView({ path: "/sors/commission?tab=formula" });

      expect((await screen.findAllByText("Pool rate")).length).toBeGreaterThan(0);
      expect(screen.getByText("Operations")).toBeInTheDocument();

      fireEvent.click(await screen.findByRole("button", { name: /Collaborative Project/ }));
      await waitFor(() => expect(screen.getAllByText("60%").length).toBeGreaterThan(0));
      expect(screen.queryByRole("button", { name: /Save split/ })).not.toBeInTheDocument();
    });

    it("shows a Sales Director the split read-only until they press Edit, and Cancel goes back", async () => {
      commissionService.isSalesDirector.mockResolvedValue(true);
      asUser(aliceUser);
      renderView({ path: "/sors/commission?tab=formula" });

      fireEvent.click(await screen.findByRole("button", { name: /Single Salesperson Project/ }));
      expect(await screen.findByRole("button", { name: /^Edit/ })).toBeInTheDocument();
      expect(screen.getByText("80%")).toBeInTheDocument();
      expect(screen.queryByLabelText("Deal Owner percent")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Save split/ })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /^Edit/ }));
      expect(screen.getByLabelText("Deal Owner percent")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
      expect(screen.queryByLabelText("Deal Owner percent")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Edit/ })).toBeInTheDocument();
    });

    it("lets a Sales Director change and save a split, then returns to the read-only view", async () => {
      commissionService.isSalesDirector.mockResolvedValue(true);
      commissionService.saveSplitsForProjectType.mockResolvedValue(SPLITS.SSP);
      asUser(aliceUser);
      renderView({ path: "/sors/commission?tab=formula" });

      fireEvent.click(await screen.findByRole("button", { name: /Single Salesperson Project/ }));
      fireEvent.click(await screen.findByRole("button", { name: /^Edit/ }));
      const owner = await screen.findByLabelText("Deal Owner percent");
      fireEvent.change(owner, { target: { value: "70" } });
      fireEvent.change(screen.getByLabelText("Sales Director percent"), { target: { value: "30" } });
      fireEvent.click(screen.getByRole("button", { name: /Save split/ }));

      await waitFor(() => {
        expect(commissionService.saveSplitsForProjectType).toHaveBeenCalledWith(
          "SSP",
          [{ shareRole: "deal_owner", percent: 70 }, { shareRole: "sales_director", percent: 30 }],
          "user-alice",
        );
      });
      await waitFor(() => expect(screen.queryByLabelText("Deal Owner percent")).not.toBeInTheDocument());
    });

    describe("who can edit what", () => {
      const openFormula = () => renderView({ path: "/sors/commission?tab=formula" });

      it("gives a Super Admin every editor: rates, department allocations, positions and splits", async () => {
        asUser(superAdmin);
        openFormula();

        expect(await screen.findByRole("button", { name: "Add rate" })).toBeInTheDocument();
        expect(await screen.findByRole("button", { name: "Edit allocations" })).toBeInTheDocument();
        fireEvent.click((await screen.findAllByRole("button", { name: /Operations/ }))[0]);
        expect(await screen.findByRole("button", { name: "Edit Operations positions" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /Single Salesperson Project/ }));
        expect(await screen.findByRole("button", { name: "Edit Single Salesperson Project split" })).toBeInTheDocument();
      });

      it("lets a Sales Director edit splits, and nothing else", async () => {
        commissionService.isSalesDirector.mockResolvedValue(true);
        asUser(aliceUser);
        openFormula();

        fireEvent.click(await screen.findByRole("button", { name: /Single Salesperson Project/ }));
        expect(await screen.findByRole("button", { name: "Edit Single Salesperson Project split" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Add rate" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Edit allocations" })).not.toBeInTheDocument();
        fireEvent.click((await screen.findAllByRole("button", { name: /Operations/ }))[0]);
        expect(await screen.findByText("Operations Manager")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /positions$/ })).not.toBeInTheDocument();
      });

      it("shows everyone else the rules read-only, positions included", async () => {
        asUser(aliceUser);
        openFormula();

        expect((await screen.findAllByText("Pool rate")).length).toBeGreaterThan(0);
        fireEvent.click((await screen.findAllByRole("button", { name: /Operations/ }))[0]);
        expect((await screen.findByText("Operations Manager")).parentElement).toHaveTextContent("60%");
        fireEvent.click(screen.getByRole("button", { name: /Single Salesperson Project/ }));
        await screen.findByText("80%");
        expect(screen.queryByRole("button", { name: /^Add rate/ })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /^Edit/ })).not.toBeInTheDocument();
      });
    });

    describe("Commission Rates", () => {
      it("shows the live rate on the row and the dated history behind it, future rates as Scheduled", async () => {
        asUser(aliceUser);
        renderView({ path: "/sors/commission?tab=formula" });

        await screen.findAllByText("Pool rate");
        // The 2999 rate is not in force yet, so the row still reads 1%.
        expect(screen.getByText("into the pool").previousElementSibling).toHaveTextContent("1%");
        fireEvent.click(screen.getByRole("button", { name: /Pool rate/ }));
        expect(screen.getByText("Scheduled")).toBeInTheDocument();
        expect(screen.getByText("In force")).toBeInTheDocument();
        expect(screen.getByText("from 2999-01-01")).toBeInTheDocument();
      });

      it("lets a Super Admin add an effective-dated rate", async () => {
        commissionService.createRate.mockResolvedValue({});
        asUser(superAdmin);
        renderView({ path: "/sors/commission?tab=formula" });

        fireEvent.click(await screen.findByRole("button", { name: "Add rate" }));
        // #1423: both needed fields carry the red asterisk.
        for (const label of ["Percent", "Effective from"]) {
          expect(screen.getByText(label).parentElement.querySelector(".text-red-11")).not.toBeNull();
        }
        fireEvent.change(screen.getByLabelText("Rate percent"), { target: { value: "2.5" } });
        fireEvent.change(screen.getByLabelText("Effective from"), { target: { value: "2026-11-01" } });
        fireEvent.click(screen.getByRole("button", { name: "Save rate" }));

        await waitFor(() => {
          expect(commissionService.createRate).toHaveBeenCalledWith({ rateType: "POOL", percent: 2.5, effectiveFrom: "2026-11-01" }, "user-admin");
        });
        await waitFor(() => expect(screen.queryByLabelText("Rate percent")).not.toBeInTheDocument());
      });
    });

    describe("Department Allocations", () => {
      it("lets a Super Admin change the allocations, and holds Save until they add to 100", async () => {
        commissionService.saveDepartmentAllocations.mockResolvedValue(DEPARTMENTS);
        asUser(superAdmin);
        renderView({ path: "/sors/commission?tab=formula" });

        fireEvent.click(await screen.findByRole("button", { name: "Edit allocations" }));
        fireEvent.change(await screen.findByLabelText("Sales allocation percent"), { target: { value: "45" } });
        expect(screen.getByRole("button", { name: "Save allocations" })).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Operations allocation percent"), { target: { value: "30" } });
        fireEvent.click(screen.getByRole("button", { name: "Save allocations" }));

        await waitFor(() => {
          expect(commissionService.saveDepartmentAllocations).toHaveBeenCalledWith(
            DEPARTMENTS.map((d) => (d.name === "Sales" ? { ...d, allocationPercent: 45 } : d.name === "Operations" ? { ...d, allocationPercent: 30 } : d)),
            "user-admin",
          );
        });
        await waitFor(() => expect(screen.queryByLabelText("Sales allocation percent")).not.toBeInTheDocument());
      });

      it("lets a Super Admin edit a department's position splits", async () => {
        commissionService.savePositionAllocations.mockResolvedValue(OPS_POSITIONS);
        asUser(superAdmin);
        renderView({ path: "/sors/commission?tab=formula" });

        fireEvent.click((await screen.findAllByRole("button", { name: /Operations/ }))[0]);
        fireEvent.click(await screen.findByRole("button", { name: "Edit Operations positions" }));
        fireEvent.change(screen.getByLabelText("Position 1 percent"), { target: { value: "70" } });
        fireEvent.change(screen.getByLabelText("Position 2 percent"), { target: { value: "30" } });
        fireEvent.click(screen.getByRole("button", { name: "Save positions" }));

        await waitFor(() => {
          expect(commissionService.savePositionAllocations).toHaveBeenCalledWith(
            "d-ops",
            [{ ...OPS_POSITIONS[0], allocationPercent: 70 }, { ...OPS_POSITIONS[1], allocationPercent: 30 }],
            "user-admin",
          );
        });
      });
    });

    it("works the formula through for a typed contract value", async () => {
      commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
      asUser(aliceUser);
      renderView({ path: "/sors/commission?tab=formula" });

      const input = await screen.findByLabelText("Contract value");
      fireEvent.change(input, { target: { value: "1120000" } });
      // 1,120,000 ÷ 1.12 = 1,000,000; less 8% = 920,000 commissionable; 1% = 9,200 pool.
      expect(await screen.findByText("₱920,000.00")).toBeInTheDocument();
      expect(screen.getByText("₱9,200.00")).toBeInTheDocument();
    });
  });
});

describe("CommissionDashboardView Releases tab", () => {
  const readiness = (scope = "all") => ({
    scope,
    rows: [
      { opportunityId: "opp-9", sorNo: "SOR-009", projectTitle: "Gamma Ropes", clientName: "Gamma", contractDate: "2026-02-10", ready: false, missing: ["project_completion", "contract_value"] },
      { opportunityId: "opp-8", sorNo: "SOR-008", projectTitle: "Delta Kit", clientName: "Delta", contractDate: "2026-02-11", ready: true, missing: [] },
    ],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    commissionService.listRateHistory.mockResolvedValue([]);
    commissionService.getCommissionDashboardData.mockResolvedValue(aliceData());
    commissionService.getReleaseReadiness.mockResolvedValue(readiness());
    commissionService.getReleases.mockResolvedValue({ canSee: false, canManage: false, releases: [] });
    commissionService.getSorReleaseConditions.mockResolvedValue({ opportunityId: "opp-9", eligible: true, ready: false, missing: [], conditions: [] });
  });

  it("is not offered to someone who neither sees nor ticks the Release Conditions", async () => {
    asUser(aliceUser);
    renderView({ path: "/sors/commission?tab=releases" });
    expect(await screen.findByRole("tab", { name: "Pool" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^Releases/ })).not.toBeInTheDocument();
    expect(commissionService.getReleaseReadiness).not.toHaveBeenCalled();
  });

  it("lists what each SOR is missing, and opens its Release Conditions", async () => {
    asUser({ id: "u-hr", accessRights: { hr: "full" } });
    renderView({ path: "/sors/commission?tab=releases" });
    expect(await screen.findByText("Project Completion, Contract value")).toBeInTheDocument();
    expect(screen.queryByText("Delta")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Gamma"));
    await waitFor(() => expect(commissionService.getSorReleaseConditions).toHaveBeenCalledWith("opp-9"));
    expect(await screen.findByRole("region", { name: "Release Conditions" })).toBeInTheDocument();
  });

  it("says which release an SOR waits for, and why, even when no condition is missing", async () => {
    const waitingRow = (over) => ({ contractDate: "2028-01-10", ready: true, missing: [], cycleStart: "2027-10-01", cycleEnd: "2028-03-31", onRelease: false, paidOutside: false, lateFor: null, ...over });
    commissionService.getReleaseReadiness.mockResolvedValue({
      scope: "all",
      rows: [
        waitingRow({ opportunityId: "late", sorNo: "SOR-1", clientName: "Late Client", release: { id: null, kind: "november", year: 2028, status: null }, waiting: ["collected_late"], lateFor: { kind: "may", year: 2028, collectionCutoff: "2028-04-30" } }),
        waitingRow({ opportunityId: "early", sorNo: "SOR-2", clientName: "Early Client", cycleEnd: "2028-09-30", release: { id: null, kind: "november", year: 2028, status: null }, waiting: ["cycle"] }),
        waitingRow({ opportunityId: "on", sorNo: "SOR-3", clientName: "On Client", release: { id: "r", kind: "may", year: 2028, status: "draft" }, onRelease: true, waiting: [] }),
        waitingRow({ opportunityId: "out", sorNo: "SOR-4", clientName: "Outside Client", release: null, paidOutside: true, waiting: [] }),
      ],
    });
    asUser({ id: "u-hr", accessRights: { hr: "full" } });
    renderView({ path: "/sors/commission?tab=releases" });
    const row = async (name) => within((await screen.findByText(name)).closest("tr"));
    expect((await row("Late Client")).getByText("November 2028")).toBeInTheDocument();
    expect((await row("Late Client")).getByText(/Collected too late for May 2028 \(cut-off .*Apr.*2028\)/)).toBeInTheDocument();
    expect((await row("Early Client")).getByText(/Waits for its cycle \(up to .*Sep.*2028\)/)).toBeInTheDocument();
    expect(screen.queryByText("On Client")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ready" }));
    expect((await row("On Client")).getByText("May 2028")).toBeInTheDocument();
    expect((await row("Outside Client")).getByText("Paid outside the app")).toBeInTheDocument();
    expect(screen.queryByText("Late Client")).not.toBeInTheDocument();
  });

  it("gives an Operations holder their own waiting list only", async () => {
    commissionService.getReleaseReadiness.mockResolvedValue(readiness("mine"));
    asUser({ id: "u-ops", isOperationsHolder: true });
    renderView({ path: "/sors/commission?tab=releases" });
    expect(await screen.findByText("Waiting for your Project Completion tick")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ready" })).not.toBeInTheDocument();
  });
});

describe("where the Commission page lands each viewer (#1618)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commissionService.getCommissionDashboardData.mockResolvedValue(dashboardData());
    commissionService.listRateHistory.mockResolvedValue([]);
  });

  it("opens the won projects for a normal employee, with a way to their own page and no tab above their level (#1905)", async () => {
    asUser(aliceUser);
    renderView({ path: "/sors/commission" });
    expect(await screen.findByRole("region", { name: "Won projects" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["ProjectsBeta", "Pool", "Formula"]);
    expect(screen.getByRole("tab", { name: /^Projects/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("My commission")).toHaveAttribute("href", "/sors/commission/mine");
    fireEvent.click(screen.getByRole("tab", { name: "Pool" }));
    expect(await screen.findByText("SOR-001")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^Projects/ }));
    expect(await screen.findByRole("region", { name: "Won projects" })).toBeInTheDocument();
  });

  it("keeps the Pool first for the full view, with the won projects beside it", async () => {
    asUser(superAdmin);
    renderView({ path: "/sors/commission" });
    expect(await screen.findByText("SOR-001")).toBeInTheDocument();
    expect(screen.getAllByRole("tab", { name: /^(Pool|Projects.*|Formula)$/ }).map((t) => t.textContent)).toEqual(["Pool", "ProjectsBeta", "Formula"]);
    fireEvent.click(screen.getByRole("tab", { name: /^Projects/ }));
    expect(await screen.findByRole("region", { name: "Won projects" })).toBeInTheDocument();
  });

  it("keeps the full view, HR and Operations holders on the dashboard, with a way to their own page", async () => {
    for (const user of [superAdmin, { ...aliceUser, accessRights: { hr: "full" } }, { ...aliceUser, isOperationsHolder: true }]) {
      asUser(user);
      const { unmount } = renderView({ path: "/sors/commission" });
      expect(await screen.findByRole("tab", { name: /^Releases/ })).toBeInTheDocument();
      expect(screen.getByText("My commission")).toHaveAttribute("href", "/sors/commission/mine");
      unmount();
    }
  });

  it("has the sales target above the Pool and the projects, and not on the other tabs", async () => {
    asUser(superAdmin);
    stubCommissionRpc({ salesTarget: { fullView: true, targets: [], years: [{ yearStart: "2027-04-01", year: "Apr 2027 to Mar 2028", releaseYear: 2028, isOver: false, result: 62, take: 20, target: 200000, sold: 125000 }] } });
    renderView({ path: "/sors/commission" });
    expect(await screen.findByRole("region", { name: "Sales target" })).toHaveTextContent("62%");
    fireEvent.click(screen.getByRole("tab", { name: /^Projects/ }));
    expect(await screen.findByRole("region", { name: "Sales target" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^Computation/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Sales target" })).not.toBeInTheDocument());
  });

  it("opens a person's page from the People list for the full view", async () => {
    asUser(superAdmin);
    renderView();
    await screen.findByText("SOR-001");
    fireEvent.click(screen.getByRole("tab", { name: /People/ }));
    fireEvent.click(screen.getByText("Bob Rep").closest("tr"));
    expect(mockNavigate).toHaveBeenCalledWith("/sors/commission/user-bob");
  });
});
