import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import RetentionMoney from "./RetentionMoney";
import { retentionService } from "@/services/retentionService";

vi.mock("@/services/retentionService", () => ({
  retentionService: { getForSor: vi.fn(), nameCollector: vi.fn(), markCollected: vi.fn() },
}));

const EMPLOYEES = [
  { id: "e1", name: "Sample Owner" },
  { id: "e2", name: "Sample Helper" },
];
const BASE = { releaseDate: "2031-06-30", collector: null, dealOwnerId: "e1", open: true, collectedOn: null, holdState: null, canWrite: true, canCollect: true };

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RetentionMoney opportunityId="o1" employees={EMPLOYEES} />
    </QueryClientProvider>,
  );

beforeEach(() => vi.clearAllMocks());

describe("RetentionMoney", () => {
  it("asks who collects it and suggests the Deal Owner", async () => {
    retentionService.getForSor.mockResolvedValue(BASE);
    show();
    expect(await screen.findByText("Who collects it?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Name Sample Owner (Deal Owner)" }));
    expect(retentionService.nameCollector).toHaveBeenCalledWith("o1", "e1");
  });

  it("only reads for someone who may not change it", async () => {
    retentionService.getForSor.mockResolvedValue({ ...BASE, canWrite: false, canCollect: false });
    show();
    expect(await screen.findByText("No one named")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("leaves a Warranty Hold's record to Commission", async () => {
    retentionService.getForSor.mockResolvedValue({ ...BASE, holdState: "waiting" });
    show();
    expect(await screen.findByText(/Finance records this under Commission/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark collected" })).not.toBeInTheDocument();
  });

  it("shows nothing when the SOR has no date", async () => {
    retentionService.getForSor.mockResolvedValue(null);
    const { container } = show();
    await vi.waitFor(() => expect(retentionService.getForSor).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
