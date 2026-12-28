import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import toast from "react-hot-toast";
import ComputationTab from "./ComputationTab";
import * as AuthContext from "../../../context/AuthContext";
import { commissionComputationService } from "../../../services/commissionComputationService";
import { commissionService } from "../../../services/commissionService";
import { setupUser } from "@/test/support";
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
/** Every department's names and amounts, which wait behind one button. */
const openList = () => press("All names and amounts");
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
    fireEvent.change(await screen.findByLabelText(/^Contract value/), { target: { value: "1000000" } });
    expect(screen.getByLabelText("Commission Pool")).toHaveTextContent("₱8,214.29");
    openList();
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
    await screen.findByLabelText(/^Contract value/);
    openList();
    fireEvent.click(screen.getByRole("radio", { name: "Single" }));
    expect(screen.getByRole("region", { name: "Sales" })).toHaveTextContent(/Deal Owner.*40%.*Sales Director.*10%/);
    expect(screen.queryByLabelText("Supporting Sales, name")).not.toBeInTheDocument();
  });
});

describe("filling from an SOR", () => {
  const deal = (over = {}) => ({ id: "d1", sorCode: "SOR-0001", clientName: "Sample Company", projectTitle: "Pump", contractValue: 500000, projectType: "SSP", salesRoleShares: [], ...over });
  const sor = () => screen.getByRole("combobox", { name: "Fill from an SOR" });
  const pick = async (user, name) => {
    await user.click(sor());
    await user.click(await screen.findByRole("option", { name: new RegExp(name) }));
  };

  beforeEach(() => {
    commissionService.getCommissionDashboardData.mockResolvedValue({
      dealLedger: [deal(), deal({ id: "d2", sorCode: "SOR-0002", clientName: "Other Company", projectTitle: "Valve", contractValue: 750000 })],
    });
  });

  it("shows the SOR that was picked, also after other fields change", async () => {
    const user = setupUser();
    renderTab();
    await waitFor(() => expect(sor()).toBeEnabled());
    expect(sor()).toHaveTextContent("Choose an SOR");

    await pick(user, "SOR-0001 · Sample Company");
    expect(sor()).toHaveTextContent("SOR-0001 · Sample Company");
    expect(screen.getByLabelText(/^Client/)).toHaveValue("Sample Company");
    type(/^Client/, "Renamed Company");
    expect(sor()).toHaveTextContent("SOR-0001 · Sample Company");

    await pick(user, "SOR-0002 · Other Company");
    expect(sor()).toHaveTextContent("SOR-0002 · Other Company");
    expect(screen.getByLabelText(/^Client/)).toHaveValue("Other Company");
    expect(screen.getByLabelText(/^Contract value/)).toHaveValue("750,000");

    // Picking the same one again puts back what was typed over.
    type(/^Client/, "Renamed Company");
    await pick(user, "SOR-0002 · Other Company");
    expect(screen.getByLabelText(/^Client/)).toHaveValue("Other Company");
  });

  it("finds an SOR by its number, client or project, words in any order", async () => {
    const user = setupUser();
    renderTab();
    await waitFor(() => expect(sor()).toBeEnabled());
    await user.click(sor());
    const search = await screen.findByPlaceholderText("Search by SOR, client or project");
    const found = () => screen.queryAllByRole("option").map((o) => o.textContent);

    await user.type(search, "valve other");
    await waitFor(() => expect(found()).toEqual(["SOR-0002 · Other CompanyValve"]));
    await user.clear(search);
    await user.type(search, "0001");
    await waitFor(() => expect(found()).toEqual(["SOR-0001 · Sample CompanyPump"]));
    await user.clear(search);
    await user.type(search, "nothing here");
    await waitFor(() => expect(found()).toEqual([]));
    expect(screen.getByText(/No SOR matches/)).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "valve{Enter}");
    await waitFor(() => expect(screen.getByLabelText(/^Client/)).toHaveValue("Other Company"));
    expect(sor()).toHaveTextContent("SOR-0002 · Other Company");
  });

  it("is empty again on the next new computation", async () => {
    const user = setupUser();
    commissionComputationService.save.mockResolvedValue("c1");
    renderTab();
    await waitFor(() => expect(sor()).toBeEnabled());
    await pick(user, "SOR-0001 · Sample Company");
    press("Save");
    await screen.findByRole("heading", { name: /CC-0003/ });
    expect(commissionComputationService.save.mock.calls[0][1]).toMatchObject({ opportunityId: "d1" });
    press("New");
    await screen.findByRole("heading", { name: "New computation" });
    expect(sor()).toHaveTextContent("Choose an SOR");
  });
});

describe("the SOR a saved computation was filled from", () => {
  const open = () => renderTab("?tab=computation&computation=c1");
  const filled = (over) => commissionComputationService.list.mockResolvedValue([record({ opportunityId: "d1", sorReference: "SOR-0001", sorLinkId: "d1", ...over })]);

  it("links to it for someone who may open it, also after a field is changed by hand", async () => {
    filled();
    commissionComputationService.save.mockResolvedValue("c1");
    open();
    expect(await screen.findByRole("link", { name: "SOR-0001" })).toHaveAttribute("href", "/sors?record=d1");
    type(/^Client/, "Renamed Company");
    press("Save changes");
    await waitFor(() => expect(commissionComputationService.save).toHaveBeenCalled());
    expect(commissionComputationService.save.mock.calls[0][1]).toMatchObject({ clientName: "Renamed Company", opportunityId: "d1" });
  });

  it("shows the reference alone when there is no link", async () => {
    filled({ sorLinkId: null });
    open();
    expect(await screen.findByText("SOR-0001")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "SOR-0001" })).not.toBeInTheDocument();
  });

  it("shows nothing for one saved without an SOR", async () => {
    open();
    await screen.findByRole("heading", { name: /CC-0003/ });
    expect(screen.queryByText("Filled from")).not.toBeInTheDocument();
  });

  it("is kept by Duplicate", async () => {
    filled({ opportunityId: null, sorLinkId: null });
    commissionComputationService.save.mockResolvedValue("c2");
    open();
    await screen.findByRole("heading", { name: /CC-0003/ });
    press("Duplicate");
    await screen.findByRole("heading", { name: /New computation/ });
    expect(screen.getByText("SOR-0001")).toBeInTheDocument();
    press("Save");
    await waitFor(() => expect(commissionComputationService.save).toHaveBeenCalled());
    expect(commissionComputationService.save.mock.calls[0]).toEqual([null, expect.objectContaining({ copyOf: "c1" })]);
  });
});

describe("the figure", () => {
  it("shows no split until there is an amount, then the names of the part it follows", async () => {
    renderTab();
    fireEvent.change(await screen.findByLabelText(/^Contract value/), { target: { value: "0" } });
    expect(screen.getByText("Type a contract value to see who gets what.")).toBeInTheDocument();
    type(/^Contract value/, "1000000");
    const figure = screen.getByRole("region", { name: "How the commission is worked out" });
    fireEvent.change(within(figure).getByLabelText("Deal Owner, name"), { target: { value: "Agent One" } });
    expect(within(figure).getByText(/^Agent One: ₱2,464.29/)).toBeInTheDocument();
    // Two people on one part share it evenly.
    fireEvent.click(within(figure).getByRole("button", { name: "Add another name" }));
    fireEvent.change(within(figure).getByLabelText("Deal Owner, name 2"), { target: { value: "Agent Two" } });
    expect(within(figure).getByText("₱1,232.14")).toBeInTheDocument();
  });

  it("follows the part someone types in from the list, and has one place to type each name", async () => {
    renderTab();
    fireEvent.change(await screen.findByLabelText(/^Contract value/), { target: { value: "1000000" } });
    openList();
    fireEvent.focus(screen.getByLabelText("Operations Manager, name"));
    expect(within(screen.getByRole("region", { name: "How the commission is worked out" })).getByText(/^Operations Manager: ₱1,642.8/)).toBeInTheDocument();
  });
});

describe("the rates", () => {
  it("shows them in one line, and opens them to change", async () => {
    renderTab();
    fireEvent.change(await screen.findByLabelText(/^Contract value/), { target: { value: "1000000" } });
    expect(screen.queryByLabelText("Pool %")).not.toBeInTheDocument();
    press("Change the rates");
    type("Pool %", "2");
    expect(screen.getByText("VAT 12%, withholding 8%, pool 2%")).toBeInTheDocument();
    expect(screen.getByLabelText("Commission Pool")).toHaveTextContent("₱16,428.57");
  });

  it("opens them again when a rate keeps it from being saved", async () => {
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    press("Change the rates");
    type("VAT %", "101");
    press("Done with the rates");
    press("Save changes");
    expect(screen.getByRole("alert")).toHaveTextContent("The rates go from 0 to 100.");
    expect(commissionComputationService.save).not.toHaveBeenCalled();
  });
});

describe("saving", () => {
  it("asks for the client before it saves, then sends numbers and names", async () => {
    commissionComputationService.save.mockResolvedValue("c2");
    renderTab();
    await screen.findByLabelText(/^Contract value/);
    type(/^Contract value/, "2,000,000");
    press("Save");
    expect(screen.getByRole("alert")).toHaveTextContent("Type the client's name first.");
    expect(screen.getByLabelText(/^Client/)).toHaveFocus();
    expect(commissionComputationService.save).not.toHaveBeenCalled();

    type(/^Client/, "New Company");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    openList();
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
    await screen.findByLabelText(/^Contract value/);
    type(/^Client/, "sample company");
    type(/^Project\s*optional$/, "PUMP");
    expect(screen.getByText(/CC-0003 is for the same client and project \(not released\)/)).toBeInTheDocument();
  });
});

describe("a saved one", () => {
  it("opens from the list with the shares it was saved with", async () => {
    renderTab();
    fireEvent.click(await screen.findByRole("cell", { name: /Sample Company/ }));
    expect(await screen.findByRole("heading", { name: /CC-0003/ })).toBeInTheDocument();
    openList();
    expect(screen.getByRole("region", { name: "Sales" })).toHaveTextContent("₱8,214.29");
    expect(screen.queryByRole("region", { name: "Operations" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("asks before it leaves something unsaved", async () => {
    renderTab("?tab=computation&computation=c1");
    await screen.findByRole("heading", { name: /CC-0003/ });
    type(/^Note/, "Changed");
    press("New");
    fireEvent.click(await screen.findByRole("button", { name: "Stay" }));
    expect(screen.getByLabelText(/^Note/)).toHaveValue("Changed");
    press("New");
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    expect(await screen.findByRole("heading", { name: "New computation" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Note/)).toHaveValue("");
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

    type(/^Note/, "Changed");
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
    type(/^Note/, "Changed");
    press("Save and print");
    press(/^Formal/);
    await waitFor(() => expect(printWindow.close).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("was deleted"));
    expect(printComputation).not.toHaveBeenCalled();
  });
});
