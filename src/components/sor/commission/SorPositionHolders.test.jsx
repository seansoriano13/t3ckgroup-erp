import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import SorPositionHolders from "./SorPositionHolders";
import HoldersEditor from "./HoldersEditor";
import { commissionService } from "../../../services/commissionService";

vi.mock("../../../services/commissionService", () => ({
  commissionService: {
    getDepartments: vi.fn(),
    getPositionHolders: vi.fn(),
    setPositionHolders: vi.fn(),
    setSorDepartments: vi.fn(),
    listCommissionChanges: vi.fn(),
  },
}));
vi.mock("../../../hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [{ id: "e1", name: "Ana Cruz" }, { id: "e2", name: "Ben Dy" }] }),
}));
vi.mock("../../ui/PeoplePicker", () => ({ default: () => null }));

const wrap = (node) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

const position = (overrides) => ({ id: "p1", name: "Warehouse", allocationPercent: 40, isFund: false, ownSet: false, unattributedPercent: 0, holders: [], ...overrides });

const breakdown = (overrides) => ({
  fullView: false,
  canOverride: false,
  usesOwnDepartments: false,
  usesOwnHolders: false,
  departmentShares: [
    { name: "Sales", isSales: true, allocationPercent: 50 },
    {
      name: "Operations",
      isSales: false,
      allocationPercent: 25,
      positions: [
        position({ holders: [{ percent: 100, employee: { id: "e1", name: "Ana Cruz" }, amount: 102.68 }] }),
        position({ id: "p2", name: "Driver", unattributedPercent: 100 }),
        position({ id: "p3", name: "Department Reserve Fund", isFund: true, allocationPercent: 20 }),
      ],
    },
  ],
  ...overrides,
});

describe("Position holders on an SOR", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commissionService.listCommissionChanges.mockResolvedValue([]);
    commissionService.getPositionHolders.mockResolvedValue([]);
    commissionService.getDepartments.mockResolvedValue([
      { id: "d1", name: "Sales", allocationPercent: 50 },
      { id: "d2", name: "Operations", allocationPercent: 50 },
    ]);
  });

  it("shows holders, what is unattributed and the fund, with nothing to change in the normal view", () => {
    wrap(<SorPositionHolders opportunityId="s1" breakdown={breakdown()} />);
    expect(screen.getByText("Ana Cruz · 100%")).toBeInTheDocument();
    expect(screen.getByText("₱102.68")).toBeInTheDocument();
    expect(screen.getByText("Unattributed: 100%")).toBeInTheDocument();
    expect(screen.getByText("Fund, never paid to a person")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Own allocation")).toBeNull();
    expect(commissionService.listCommissionChanges).not.toHaveBeenCalled();
  });

  it("marks an SOR that uses its own set", () => {
    wrap(<SorPositionHolders opportunityId="s1" breakdown={breakdown({ usesOwnDepartments: true, usesOwnHolders: true })} />);
    expect(screen.getByText("Own allocation")).toBeInTheDocument();
    expect(screen.getByText("Own holders")).toBeInTheDocument();
  });

  it("saves the SOR's own allocation only when it adds up to 100, and can clear it", async () => {
    wrap(<SorPositionHolders opportunityId="s1" breakdown={breakdown({ canOverride: true, usesOwnDepartments: true })} />);
    fireEvent.click(screen.getByRole("button", { name: "Change allocation for this SOR" }));
    const operations = await screen.findByLabelText("Operations percent on this SOR");
    const save = screen.getByRole("button", { name: "Save for this SOR" });
    expect(save).toBeDisabled();
    fireEvent.change(operations, { target: { value: "50" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(commissionService.setSorDepartments).toHaveBeenCalledWith("s1", [
        { departmentId: "d1", percent: 50 },
        { departmentId: "d2", percent: 50 },
      ]),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Change allocation for this SOR" }));
    fireEvent.click(screen.getByRole("button", { name: "Use company allocation" }));
    await waitFor(() => expect(commissionService.setSorDepartments).toHaveBeenCalledWith("s1", []));
  });

  it("names its own holders from the company's of its Contract Date, with no days", async () => {
    commissionService.getPositionHolders.mockImplementation(async (id) =>
      id ? [] : [
        { positionId: "p1", employeeId: "e1", name: "Ana Cruz", percent: null, startsOn: null, endsOn: "2026-02-14" },
        { positionId: "p1", employeeId: "e2", name: "Ben Dy", percent: null, startsOn: "2026-02-15", endsOn: null },
      ],
    );
    wrap(<SorPositionHolders opportunityId="s1" breakdown={breakdown({ canOverride: true, rateAsOfDate: "2026-02-14" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Change Warehouse holders on this SOR" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save holders" }));
    expect(screen.queryByText("Start day")).toBeNull();
    await waitFor(() => expect(commissionService.setPositionHolders).toHaveBeenCalledWith("p1", [{ employeeId: "e1", percent: null }], "s1"));
  });

  it("shows the old and new days in the history", async () => {
    commissionService.listCommissionChanges.mockResolvedValue([
      {
        id: "c1", label: "Operations: Warehouse", created_at: "2026-02-15T01:00:00Z", actor: { name: "Demo Admin" },
        old_value: [{ employeeId: "e1", name: "Ana Cruz", percent: null }],
        new_value: [{ employeeId: "e1", name: "Ana Cruz", percent: 60, startsOn: null, endsOn: "2026-02-14" }],
      },
    ]);
    wrap(<SorPositionHolders opportunityId="s1" breakdown={breakdown({ fullView: true })} />);
    expect(await screen.findByText(/Ana Cruz → Ana Cruz 60% \(until Feb 14, 2026\)/)).toBeInTheDocument();
  });
});

describe("holders editor", () => {
  const two = [{ employeeId: "e1", percent: null }, { employeeId: "e2", percent: null }];

  it("saves an even split with no percentages", () => {
    const onSave = vi.fn();
    wrap(<HoldersEditor positionName="Warehouse" saved={two} onSave={onSave} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Save holders" }));
    expect(onSave).toHaveBeenCalledWith(two);
  });

  it("wants typed percentages for every holder, adding to 100", () => {
    const onSave = vi.fn();
    wrap(<HoldersEditor positionName="Warehouse" saved={two} onSave={onSave} onCancel={() => {}} />);
    const save = screen.getByRole("button", { name: "Save holders" });
    fireEvent.change(screen.getByLabelText("Ana Cruz percent of Warehouse"), { target: { value: "70" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Ben Dy percent of Warehouse"), { target: { value: "30" } });
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith([{ employeeId: "e1", percent: 70 }, { employeeId: "e2", percent: 30 }]);
  });
});
