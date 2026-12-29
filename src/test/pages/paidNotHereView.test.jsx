import { screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PurchasingDashboardPage from "@/pages/purchasing/dashboard/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { stubRpc } from "@/test/msw/server";
import { downloadXlsx } from "@/utils/xlsx";

/** The Paid but not here view of the Purchasing Dashboard (#2005). Who gets which rows is the policy tier's. */

const mockUser = vi.hoisted(() => ({ current: null }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false, logout: vi.fn() }),
}));
vi.mock("@/utils/xlsx", () => ({ downloadXlsx: vi.fn() }));

const ROW = {
  ipas_id: "ipas-1",
  ipas_number: "TGIPAS_901",
  po_number: "P09001",
  supplier: "Faraway Supplier",
  sors: [{ id: "sor-1", reference: "S09001" }],
  first_paid_on: "2026-01-05",
  days_waited: 40,
  expected_on: "2026-01-20",
  status: "shipped",
  on_hold: false,
  missing: [{ line_id: 1, name: "Pump", unit: "Unit", ordered: 10, received: 6, missing: 4 }],
  paid_amount: 150.5,
  order_amount: 1234,
  currency: "USD",
};
const UNDATED = { ...ROW, ipas_id: "ipas-2", ipas_number: "TGIPAS_902", po_number: "P09002", supplier: "Nearby Trading", sors: [], days_waited: 1, expected_on: null, missing: [] };
const hidden = (row) => ({ ...row, paid_amount: null, order_amount: null, currency: null });

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}{location.search}</output>;
}

const renderView = (entry = "/purchasing/dashboard?view=paid-not-here") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/purchasing/dashboard" element={<PurchasingDashboardPage />} />
        <Route path="/purchasing/ipas/:id" element={<p>IPAS page</p>} />
        <Route path="/" element={<p>Home page</p>} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );

const rowsShown = () => screen.getAllByTestId("paid-not-here-row");

describe("Paid but not here", () => {
  beforeEach(() => {
    vi.mocked(downloadXlsx).mockClear();
    mockUser.current = makeEmployee({ name: "Cashier", accessRights: { finance: "full" } });
    stubRpc("paid_not_here_rows", () => [ROW, UNDATED]);
    stubRpc("purchasing_dashboard_rows", () => []);
    stubRpc("ipas_sor_headers", () => []);
    localStorage.clear();
  });

  it("shows the wait, the expected day, what is missing and the amounts, and opens the IPAS", async () => {
    const user = setupUser();
    renderView();
    await screen.findByText("TGIPAS_901");
    const [first, second] = rowsShown();
    expect(within(first).getByText("40 days")).toBeInTheDocument();
    expect(within(first).getByText("4 of 10 Unit")).toBeInTheDocument();
    expect(within(first).getByText(/days? past its date/)).toBeInTheDocument();
    expect(within(first).getByText("$150.50")).toBeInTheDocument();
    expect(within(second).getByText("1 day")).toBeInTheDocument();
    expect(within(second).getByText("No date")).toBeInTheDocument();
    await user.click(first);
    expect(screen.getByTestId("where")).toHaveTextContent("/purchasing/ipas/ipas-1");
  });

  it("is reached from the tracker's view switch and kept in the address", async () => {
    const user = setupUser();
    renderView("/purchasing/dashboard");
    await user.click(await screen.findByRole("tab", { name: "Paid but not here" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/purchasing/dashboard?view=paid-not-here");
    expect(await screen.findByText("TGIPAS_901")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "By project" }));
    expect(screen.getByTestId("where").textContent).toBe("/purchasing/dashboard");
  });

  it("exports the rows the search shows", async () => {
    const user = setupUser();
    renderView();
    await screen.findByText("TGIPAS_901");
    await user.type(screen.getByPlaceholderText(/Search IPAS/), "nearby");
    expect(rowsShown()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Export to Excel" }));
    const [, sheet] = vi.mocked(downloadXlsx).mock.calls[0];
    expect(sheet.header).toContain("Paid");
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0][0]).toBe("TGIPAS_902");
    expect(sheet.rows[0][6]).toBe("No date");
  });

  it("has no amount on screen or in the file when the database sends none", async () => {
    stubRpc("paid_not_here_rows", () => [hidden(ROW)]);
    const user = setupUser();
    renderView();
    await screen.findByText("TGIPAS_901");
    expect(screen.queryByText("Paid", { selector: "th, th *" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Export to Excel" }));
    const [, sheet] = vi.mocked(downloadXlsx).mock.calls[0];
    expect(sheet.header).not.toContain("Paid");
    expect(sheet.header).not.toContain("Order amount");
    expect(sheet.rows[0]).toHaveLength(sheet.header.length);
  });

  it("says so when nothing is waiting", async () => {
    stubRpc("paid_not_here_rows", () => []);
    renderView();
    expect(await screen.findByText("Nothing paid is still on the way")).toBeInTheDocument();
  });

  it("sends someone without the Dashboard home", async () => {
    mockUser.current = makeEmployee({ name: "Nobody" });
    renderView();
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });
});
