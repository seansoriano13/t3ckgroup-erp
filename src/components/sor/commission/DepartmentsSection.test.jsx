import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DepartmentsSection from "./DepartmentsSection";
import { commissionService } from "../../../services/commissionService";
import { manilaToday } from "../../../lib/manilaDate";

vi.mock("../../../services/commissionService", () => ({
  commissionService: {
    getDepartments: vi.fn(),
    getPositions: vi.fn(),
    getPositionHolders: vi.fn(),
    setPositionHolders: vi.fn(),
    setManagerPosition: vi.fn(),
    listCommissionChanges: vi.fn(),
  },
}));

vi.mock("../../../hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [{ id: "e1", name: "Ana Cruz" }, { id: "e2", name: "Ben Dy" }] }),
}));
// The picker's own test covers choosing: here it adds Ana.
vi.mock("../../ui/PeoplePicker", () => ({
  default: ({ value, onChange }) => (
    <span onClick={() => onChange([...value, { type: "employee", id: "e1" }])}>Add Ana</span>
  ),
}));

const show = (canEdit) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DepartmentsSection departments={[{ name: "Operations", allocationPercent: 25, isSales: false }]} canViewAllFinancials={false} canEdit={canEdit} />
    </QueryClientProvider>,
  );

describe("Position Holders on the Formula tab", () => {
  beforeEach(() => {
    commissionService.getDepartments.mockResolvedValue([{ id: "d1", name: "Operations", allocationPercent: 25 }]);
    commissionService.getPositions.mockResolvedValue([
      { id: "p1", name: "Warehouse", allocationPercent: 80 },
      { id: "p2", name: "Department Reserve Fund", allocationPercent: 20 },
    ]);
    commissionService.getPositionHolders.mockResolvedValue([{ positionId: "p1", employeeId: "e1", name: "Ana Cruz", percent: null }]);
  });

  it("names each Position's holders; the fund takes none", async () => {
    show(true);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    expect(await screen.findByText("Ana Cruz")).toBeInTheDocument();
    expect(screen.getByText("Fund, never paid to a person")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Warehouse holders" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Department Reserve Fund holders" })).toBeNull();
  });

  it("offers no editing to anyone but a Super Admin", async () => {
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    expect(await screen.findByText("Ana Cruz")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /holders/ })).toBeNull();
  });

  it("lets a Super Admin choose the manager position, never the fund", async () => {
    commissionService.getPositions.mockResolvedValue([
      { id: "p1", name: "Warehouse", allocationPercent: 50, isManager: true },
      { id: "p3", name: "Driver", allocationPercent: 30 },
      { id: "p2", name: "Department Reserve Fund", allocationPercent: 20 },
    ]);
    commissionService.setManagerPosition.mockResolvedValue();
    show(true);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    expect(await screen.findByText("Manager")).toBeInTheDocument();
    const user = userEvent.setup();
    const choose = async (name) => {
      await user.click(screen.getByRole("combobox", { name: "Operations manager position" }));
      expect(screen.queryByRole("option", { name: /Reserve Fund/ })).toBeNull();
      await user.click(await screen.findByRole("option", { name }));
    };
    await choose("Driver");
    await waitFor(() => expect(commissionService.setManagerPosition).toHaveBeenCalledWith("d1", "p3"));
    await choose("None");
    await waitFor(() => expect(commissionService.setManagerPosition).toHaveBeenLastCalledWith("d1", null));
  });

  it("shows which one it is to everyone, without the choice", async () => {
    commissionService.getPositions.mockResolvedValue([{ id: "p1", name: "Warehouse", allocationPercent: 100, isManager: true }]);
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    expect(await screen.findByText("Manager")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /manager position/ })).toBeNull();
  });

  const rowOf = (name) => screen.getByText(name).closest("li");
  const HANDOVER = [
    { positionId: "p1", employeeId: "e1", name: "Ana Cruz", percent: null, startsOn: null, endsOn: "2020-06-30" },
    { positionId: "p1", employeeId: "e2", name: "Ben Dy", percent: null, startsOn: "2020-07-01", endsOn: null },
  ];

  it("shows each holder's days, and marks who no longer holds it or does not yet", async () => {
    commissionService.getPositionHolders.mockResolvedValue([
      ...HANDOVER,
      { positionId: "p1", employeeId: "e3", name: "Cora Lim", percent: null, startsOn: "2999-01-01", endsOn: null },
    ]);
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    await screen.findByText("Ana Cruz");
    expect(within(rowOf("Ana Cruz")).getByText("until Jun 30, 2020")).toBeInTheDocument();
    expect(within(rowOf("Ana Cruz")).getByText("Past")).toBeInTheDocument();
    expect(within(rowOf("Ben Dy")).getByText("from Jul 1, 2020")).toBeInTheDocument();
    expect(within(rowOf("Ben Dy")).queryByText("Past")).toBeNull();
    expect(within(rowOf("Cora Lim")).getByText("Upcoming")).toBeInTheDocument();
    // Today's holder first, the past one last.
    expect(screen.getAllByText(/^(Ana Cruz|Ben Dy|Cora Lim)$/).map((el) => el.textContent)).toEqual(["Ben Dy", "Cora Lim", "Ana Cruz"]);
  });

  it("still counts someone whose last day is today, and says when no one holds it now", async () => {
    commissionService.getPositionHolders.mockResolvedValue([{ ...HANDOVER[0], endsOn: manilaToday() }]);
    const { unmount } = show(false);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    await screen.findByText("Ana Cruz");
    expect(screen.queryByText("Past")).toBeNull();
    unmount();

    commissionService.getPositionHolders.mockResolvedValue([HANDOVER[0]]);
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    expect(await screen.findByText("No holder now: unattributed")).toBeInTheDocument();
    expect(screen.getByText("Past")).toBeInTheDocument();
  });

  it("saves the days with each holder, and the same person again for later days", async () => {
    commissionService.getPositionHolders.mockResolvedValue(HANDOVER);
    commissionService.setPositionHolders.mockResolvedValue();
    show(true);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit Warehouse holders" }));
    const save = screen.getByRole("button", { name: "Save holders" });

    const end = screen.getByLabelText("Ben Dy end day as Warehouse");
    fireEvent.change(end, { target: { value: "2020-06-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent("The end day can't be before the start day.");
    expect(save).toBeDisabled();
    fireEvent.change(end, { target: { value: "2020-12-31" } });
    expect(save).toBeEnabled();

    fireEvent.click(screen.getByText("Add Ana"));
    expect(screen.getByRole("alert")).toHaveTextContent(/Name each holder once/);
    fireEvent.change(screen.getAllByLabelText("Ana Cruz start day as Warehouse")[1], { target: { value: "2021-01-01" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(commissionService.setPositionHolders).toHaveBeenCalledWith("p1", [
        { employeeId: "e1", percent: null, startsOn: null, endsOn: "2020-06-30" },
        { employeeId: "e2", percent: null, startsOn: "2020-07-01", endsOn: "2020-12-31" },
        { employeeId: "e1", percent: null, startsOn: "2021-01-01", endsOn: null },
      ]),
    );
  });
});
