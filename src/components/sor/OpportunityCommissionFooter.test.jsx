import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import OpportunityCommissionFooter from "./OpportunityCommissionFooter";
import { commissionService } from "../../services/commissionService";
import * as AuthContext from "../../context/AuthContext";

const mockNavigate = vi.fn();
vi.mock("react-router", () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock("../../services/commissionService", () => ({
  commissionService: {
    getCommissionBreakdownForOpportunity: vi.fn(),
  },
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("OpportunityCommissionFooter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows every figure in the full view", async () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "user-admin", accessRights: { super_admin: "full" }, name: "Boss Admin" },
    });

    commissionService.getCommissionBreakdownForOpportunity.mockResolvedValue({
      fullView: true,
      commissionPool: 8214.29,
      commissionableRevenue: 821428.57,
      departmentShares: [{ name: "Sales", isSales: true, allocationPercent: 50, amount: 4107.14 }],
      salesRoleShares: [
        { role: "deal_owner", percent: 60, employee: { id: "u1", name: "Alice Owner" }, amount: 2464.29 },
        { role: "supporting_salesperson", percent: 30, employee: { id: "u2", name: "Bob Support" }, amount: 1232.14 },
        { role: "sales_director", percent: 10, employee: { id: "u3", name: "Dave Director" }, amount: 410.71 },
      ],
    });

    render(
      <OpportunityCommissionFooter
        opportunity={{ id: "opp-123", opportunity_no: "SOR-001" }}
      />,
      { wrapper: createWrapper() }
    );

    expect(screen.getByText(/Calculating commission estimate/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("₱8,214.29")).toBeInTheDocument();
      expect(screen.getByText("₱821,428.57")).toBeInTheDocument();
      expect(screen.getByText("₱4,107.14")).toBeInTheDocument();
    });

    // Verify Deal Owner and supporting cast amounts
    expect(screen.getByText("Alice Owner")).toBeInTheDocument();
    expect(screen.getByText("₱2,464.29")).toBeInTheDocument();
    expect(screen.getByText("Bob Support")).toBeInTheDocument();
    expect(screen.getByText("₱1,232.14")).toBeInTheDocument();
    expect(screen.getByText("Dave Director")).toBeInTheDocument();
    expect(screen.getByText("₱410.71")).toBeInTheDocument();
  });

  it("shows a normal employee their own amount and the percentages only", async () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      // Neither a head nor a "finance" department name opens anyone else's figures: the data decides.
      user: { id: "u1", name: "Alice Owner", is_head: true, department: "Finance" },
    });

    // What the database serves in the normal view: no other amount is in it at all.
    commissionService.getCommissionBreakdownForOpportunity.mockResolvedValue({
      fullView: false,
      rates: { vatPercent: 12, withholdingPercent: 8, poolPercent: 1 },
      departmentShares: [{ name: "Sales", isSales: true, allocationPercent: 50 }],
      salesRoleShares: [
        { role: "deal_owner", percent: 60, employee: { id: "u1", name: "Alice Owner" }, amount: 2464.29 },
        { role: "supporting_salesperson", percent: 30, employee: { id: "u2", name: "Bob Support" } },
        { role: "sales_director", percent: 10, employee: { id: "u3", name: "Dave Director" } },
      ],
    });

    render(<OpportunityCommissionFooter opportunity={{ id: "opp-123" }} />, { wrapper: createWrapper() });

    expect(await screen.findByText("₱2,464.29")).toBeInTheDocument();
    expect(screen.getByText("You see your own amounts only.")).toBeInTheDocument();
    // Commissionable Revenue and the Commission Pool are masked; the Sales share is its percentage.
    expect(screen.getAllByText("••••••")).toHaveLength(2);
    expect(screen.getByText("50% of the pool")).toBeInTheDocument();
    expect(screen.getByText("30% Share")).toBeInTheDocument();
    expect(screen.getByText("10% Share")).toBeInTheDocument();
  });

  it("navigates to commission dashboard on click", async () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "user-admin", accessRights: { super_admin: "full" } },
    });

    commissionService.getCommissionBreakdownForOpportunity.mockResolvedValue({
      fullView: true,
      commissionPool: 5000,
      commissionableRevenue: 500000,
      departmentShares: [],
      salesRoleShares: [],
    });

    const onClose = vi.fn();
    render(
      <OpportunityCommissionFooter
        opportunity={{ id: "opp-123", opportunity_no: "SOR-001" }}
        onClose={onClose}
      />,
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(screen.getByText("₱5,000.00")).toBeInTheDocument();
    });

    const btn = screen.getByRole("button", { name: /View in Commission/i });
    fireEvent.click(btn);

    expect(onClose).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith("/sors/commission?record=opp-123");
  });
});
