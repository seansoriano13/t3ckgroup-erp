import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DepartmentsSection from "./DepartmentsSection";
import { commissionService } from "../../../services/commissionService";

vi.mock("../../../services/commissionService", () => ({
  commissionService: {
    getDepartments: vi.fn(),
    getPositions: vi.fn(),
    getPositionHolders: vi.fn(),
    listCommissionChanges: vi.fn(),
  },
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
});
