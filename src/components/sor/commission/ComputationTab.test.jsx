import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import toast from "react-hot-toast";
import ComputationTab from "./ComputationTab";
import * as AuthContext from "../../../context/AuthContext";
import { commissionComputationService } from "../../../services/commissionComputationService";
import { commissionService } from "../../../services/commissionService";
import { openComputationPrintWindow, printComputation } from "../../../lib/pdf/commissionComputationPrinter";

vi.mock("../../../services/commissionComputationService", () => ({
  commissionComputationService: { list: vi.fn(), save: vi.fn(), remove: vi.fn(), history: vi.fn(), getDepartments: vi.fn() },
}));
vi.mock("../../../services/commissionService", () => ({
  commissionService: { getPositionHolders: vi.fn(), getSplitsForProjectType: vi.fn(), getCommissionDashboardData: vi.fn() },
}));
vi.mock("../../../lib/pdf/commissionComputationPrinter", () => ({ openComputationPrintWindow: vi.fn(), printComputation: vi.fn() }));
vi.mock("../../../hooks/useEmployees", () => ({ useEmployees: () => ({ data: [{ id: "e1", name: "Demo Seller" }] }) }));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const SPLITS = {
  SSP: [{ shareRole: "deal_owner", percent: 80 }, { shareRole: "sales_director", percent: 20 }],
  CP: [{ shareRole: "deal_owner", percent: 60 }, { shareRole: "supporting_salesperson", percent: 20 }, { shareRole: "sales_director", percent: 20 }],
  STRATEGIC: [],
};
const DEPARTMENTS = [
  { key: "sales", name: "Sales", percent: 50, positions: [] },
  { key: "operations", name: "Operations", percent: 50, positions: [{ id: "p1", name: "Operations Manager", percent: 40 }] },
];
const record = (over = {}) => ({
  id: "c1",
  number: 3,
  clientName: "Sample Company",
  projectTitle: "Pump",
  contractValue: 1000000,
  projectType: "CP",
  vatPercent: 12,
  withholdingPercent: 8,
  poolPercent: 1,
  collectedOn: "2026-11-03",
  releasedOn: "",
  note: "",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: null,
  madeBy: "Demo Boss",
  // Saved when the pool was split another way: it must stay that way.
  departments: [{ key: "sales", name: "Sales", percent: 100, parts: [{ key: "deal_owner", label: "Deal Owner", percent: 100, fund: false, names: ["Agent One"] }] }],
  ...over,
});

const renderTab = (search = "?tab=computation") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/sors/commission${search}`]}>
        <ComputationTab rates={{ vat: 12, withholding: 8, pool: 1 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "boss", name: "Demo Boss" } });
  commissionComputationService.list.mockResolvedValue([record()]);
  commissionComputationService.history.mockResolvedValue([]);
  commissionComputationService.getDepartments.mockResolvedValue(DEPARTMENTS);
  commissionService.getPositionHolders.mockResolvedValue([]);
  commissionService.getSplitsForProjectType.mockImplementation(async (t) => SPLITS[t]);
  commissionService.getCommissionDashboardData.mockResolvedValue({ dealLedger: [] });
});

describe("working one out", () => {
  it("splits the amount as it is typed, down to each name", async () => {
    renderTab();
    fireEvent.change(await screen.findByLabelText("Contract value"), { target: { value: "1000000" } });
    expect(screen.getByLabelText("Commission Pool")).toHaveTextContent("₱8,214.29");
    const sales = screen.getByRole("region", { name: "Sales" });
    expect(sales).toHaveTextContent("Deal Owner₱2,464.29");
    // Three in Sales, one Position, and the rest of Operations, which has no Position yet.
    expect(screen.getByText("5 parts add up")).toBeInTheDocument();

    type("Supporting Sales, name", "Agent Two");
    fireEvent.click(screen.getByRole("button", { name: "Add another name to Supporting Sales" }));
    type("Supporting Sales, name 2", "Agent Three");
    expect(within(sales).getByText("₱410.72")).toBeInTheDocument();
    expect(within(sales).getByText("₱410.71")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Operations" })).toHaveTextContent(/No position set yet₱2,464.28/);
  });

  it("changes the Sales split with the Project Type", async () => {
    renderTab();
    await screen.findByLabelText("Contract value");
    fireEvent.click(screen.getByRole("radio", { name: "Single" }));
    expect(screen.getByRole("region", { name: "Sales" })).toHaveTextContent(/Deal Owner.*40%.*Sales Director.*10%/);
    expect(screen.queryByLabelText("Supporting Sales, name")).not.toBeInTheDocument();
  });
});

describe("saving", () => {
  it("asks for the client before it saves, then sends numbers and names", async () => {
    commissionComputationService.save.mockResolvedValue("c2");
    renderTab();
    await screen.findByLabelText("Contract value");
    type("Contract value", "2,000,000");
    press("Save");
    expect(toast.error).toHaveBeenCalledWith("Type the client's name first.");
    expect(commissionComputationService.save).not.toHaveBeenCalled();

    type(/^Client/, "New Company");
    type("Deal Owner, name", " Agent One ");
    commissionComputationService.list.mockResolvedValue([record({ id: "c2", number: 4, clientName: "New Company" }), record()]);
    press("Save");
    expect(await screen.findByRole("heading", { name: /CC-0004/ })).toBeInTheDocument();
    const [id, values] = commissionComputationService.save.mock.calls[0];
    expect(id).toBeNull();
    expect(values).toMatchObject({ clientName: "New Company", contractValue: 2000000, vatPercent: 12, projectType: "CP" });
    expect(values.departments[0].parts[0].names).toEqual(["Agent One"]);
  });

  it("warns when the same client and project were computed before", async () => {
    renderTab();
    await screen.findByLabelText("Contract value");
    type(/^Client/, "sample company");
    type("Project", "PUMP");
    expect(screen.getByText(/CC-0003 is for the same client and project \(not released\)/)).toBeInTheDocument();
  });
});

describe("a saved one", () => {
  it("opens from the list with the shares it was saved with", async () => {
    renderTab();
    fireEvent.click(await screen.findByRole("cell", { name: /Sample Company/ }));
    expect(await screen.findByRole("heading", { name: /CC-0003/ })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Sales" })).toHaveTextContent("₱8,214.29");
    expect(screen.queryByRole("region", { name: "Operations" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("asks before it leaves something unsaved", async () => {
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    type("Note", "Changed");
    press("New");
    fireEvent.click(await screen.findByRole("button", { name: "Stay" }));
    expect(screen.getByLabelText("Note")).toHaveValue("Changed");
    press("New");
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    expect(await screen.findByRole("heading", { name: "New computation" })).toBeInTheDocument();
    expect(screen.getByLabelText("Note")).toHaveValue("");
  });

  it("duplicates into a new one, without the dates", async () => {
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    press("Duplicate");
    expect(await screen.findByRole("heading", { name: /New computation.*Not saved yet/ })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Client/)).toHaveValue("Sample Company");
    expect(screen.getByLabelText("Date collected")).toHaveValue("");
  });

  it("deletes only after a yes", async () => {
    commissionComputationService.remove.mockResolvedValue();
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    press("Delete");
    expect(commissionComputationService.remove).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(commissionComputationService.remove).toHaveBeenCalledWith("c1"));
    expect(await screen.findByRole("heading", { name: "New computation" })).toBeInTheDocument();
  });

  it("shows who changed what", async () => {
    commissionComputationService.history.mockResolvedValue([
      { id: "h1", action: "changed", created_at: "2026-12-02T00:00:00Z", actor: { name: "Demo Boss" }, changes: [{ field: "Client", old: "A", new: "B" }] },
    ]);
    renderTab("?tab=computation&computation=c1");
    expect(await screen.findByText("Client: A → B")).toBeInTheDocument();
  });
});

describe("printing", () => {
  it("prints a saved one as it is, and saves first when something changed", async () => {
    const printWindow = { close: vi.fn() };
    openComputationPrintWindow.mockReturnValue(printWindow);
    commissionComputationService.save.mockResolvedValue("c1");
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    press("Print");
    press(/^Formal/);
    await waitFor(() => expect(printComputation).toHaveBeenCalledWith("c1", { printWindow, style: "formal", printedBy: "Demo Boss" }));
    expect(commissionComputationService.save).not.toHaveBeenCalled();

    type("Note", "Changed");
    press("Save and print");
    press(/^Colour/);
    await waitFor(() => expect(printComputation).toHaveBeenLastCalledWith("c1", expect.objectContaining({ style: "colour" })));
    expect(commissionComputationService.save).toHaveBeenCalledTimes(1);
  });

  it("closes the blank window and says why when the save fails", async () => {
    const printWindow = { close: vi.fn() };
    openComputationPrintWindow.mockReturnValue(printWindow);
    commissionComputationService.save.mockRejectedValue(new Error("This Commission Computation was deleted. Save it as a new one."));
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    type("Note", "Changed");
    press("Save and print");
    press(/^Formal/);
    await waitFor(() => expect(printWindow.close).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("was deleted"));
    expect(printComputation).not.toHaveBeenCalled();
  });
});
