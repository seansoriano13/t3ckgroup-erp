import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PurchasingDashboardPage from "@/pages/purchasing/dashboard/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { stubRpc } from "@/test/msw/server";
import { odooService } from "@/services/odooService";

/** The Total needed view of the Purchasing Dashboard (#2006). Which items are counted is the policy tier's. */

const mockUser = vi.hoisted(() => ({ current: null }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false, logout: vi.fn() }),
}));

const line = (id, over = {}) => ({
  item_id: id,
  product_id: 11,
  product_name: "Harness",
  unit: "pc",
  quantity: 6,
  status: "to_purchase",
  request_id: `request-${id}`,
  request_number: `PR_000${id}`,
  request_title: null,
  sor_reference: "S09001",
  project_title: "Rope Rescue",
  needed_on: "2027-03-01",
  date_kind: "needed_by",
  ...over,
});
const ROWS = [
  line("1"),
  line("2", { quantity: 4, needed_on: "2027-02-01", date_kind: "deadline", sor_reference: "S09002" }),
  line("3", { product_id: null, product_name: "Custom bracket", quantity: 2, needed_on: null, date_kind: null }),
];

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}{location.search}</output>;
}

const renderView = (entry = "/purchasing/dashboard?view=total-needed") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/purchasing/dashboard" element={<PurchasingDashboardPage />} />
        <Route path="/" element={<p>Home page</p>} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );

const harness = () => screen.getByRole("button", { name: /Harness/ });

describe("Total needed", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockUser.current = makeEmployee({ name: "Buyer", accessRights: { purchasing: "full" } });
    stubRpc("total_needed_rows", () => ROWS);
    stubRpc("purchasing_dashboard_rows", () => []);
    stubRpc("ipas_sor_headers", () => []);
    localStorage.clear();
  });

  it("shows one total per product, opens to its projects, and lists hand-typed items apart", async () => {
    const user = setupUser();
    renderView();
    await screen.findByText("Custom bracket");
    const [product, typed] = screen.getAllByTestId("total-needed-row");
    expect(within(product).getByText("10 pc")).toBeInTheDocument();
    expect(within(product).getByText("Feb 1, 2027")).toBeInTheDocument();
    expect(within(typed).getByText("2 pc")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Typed by hand" })).getByText("Custom bracket")).toBeInTheDocument();
    expect(screen.queryByTestId("total-needed-line")).not.toBeInTheDocument();
    await user.click(harness());
    const lines = screen.getAllByTestId("total-needed-line");
    expect(lines.map((l) => l.textContent)).toEqual([expect.stringContaining("Deadline Feb 1, 2027"), expect.stringContaining("Needed by Mar 1, 2027")]);
  });

  it("is reached from the view switch and kept in the address", async () => {
    const user = setupUser();
    renderView("/purchasing/dashboard");
    await user.click(await screen.findByRole("tab", { name: "Total needed" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/purchasing/dashboard?view=total-needed");
    expect(await screen.findByText("Custom bracket")).toBeInTheDocument();
  });

  it("reads free stock only when asked, and leaves the total alone", async () => {
    const fetch = vi.spyOn(odooService, "fetchStock").mockResolvedValue({ success: true, stock: { products: { 11: { free: 4, type: "product" } } } });
    const user = setupUser();
    renderView();
    await screen.findByText("Custom bracket");
    expect(fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Read free stock" }));
    expect(await screen.findByText(/^Free stock 4, read \d{1,2}:\d{2}\s[AP]M$/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith([11]);
    expect(screen.getByText("10 pc")).toBeInTheDocument();
  });

  it("says a free stock read failed and keeps the list", async () => {
    vi.spyOn(odooService, "fetchStock").mockResolvedValue({ success: false, message: "Odoo is down" });
    const user = setupUser();
    renderView();
    await screen.findByText("Custom bracket");
    await user.click(screen.getByRole("button", { name: "Read free stock" }));
    expect((await screen.findAllByText("Could not read free stock")).length).toBeGreaterThan(0);
    expect(screen.getByText("10 pc")).toBeInTheDocument();
  });

  it("copies a canvass message with no project on it", async () => {
    const user = setupUser();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    renderView();
    await screen.findByText("Custom bracket");
    await user.click(screen.getAllByRole("button", { name: "Start a canvass message" })[0]);
    await waitFor(() => expect(write).toHaveBeenCalled());
    const text = write.mock.calls[0][0];
    expect(text).toContain("Harness\nQuantity: 10 pc");
    expect(text).not.toMatch(/S0900|Rope|PR_/);
  });

  it("shows the message to select when the clipboard is refused", async () => {
    const user = setupUser();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    renderView();
    await screen.findByText("Custom bracket");
    await user.click(screen.getAllByRole("button", { name: "Start a canvass message" })[0]);
    expect((await screen.findByRole("textbox", { name: "Canvass message for Harness" })).value).toContain("Quantity: 10 pc");
  });

  it("searches by SOR", async () => {
    const user = setupUser();
    renderView();
    await screen.findByText("Custom bracket");
    await user.type(screen.getByPlaceholderText(/Search product/), "S09002");
    expect(screen.getAllByTestId("total-needed-row")).toHaveLength(1);
  });

  it("says so when nothing is waiting, and sends someone without the Dashboard home", async () => {
    stubRpc("total_needed_rows", () => []);
    const { unmount } = renderView();
    expect(await screen.findByText("Nothing is waiting to be bought")).toBeInTheDocument();
    unmount();
    mockUser.current = makeEmployee({ name: "Nobody" });
    renderView();
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });
});
