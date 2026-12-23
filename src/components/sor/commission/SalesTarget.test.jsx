import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { salesTargetService } from "../../../services/salesTargetService";
import { commissionService } from "../../../services/commissionService";
import ChangeHistory from "./ChangeHistory";
import OpenBeforeApproval from "./OpenBeforeApproval";
import SalesTarget from "./SalesTarget";
import SalesTargetSection from "./SalesTargetSection";
import { bandsFromRows } from "./bandRows";
import { DEDUCTION_TABLE, deductionLine } from "./salesTargetView";

// Every amount and percentage here is made up.
const BANDS = [{ from: 90, to: 99, take: 5 }, { from: 60, to: 89, take: 20 }, { from: 0, to: 59, take: 50 }];
const YEAR = { yearStart: "2027-04-01", year: "Apr 2027 to Mar 2028", releaseYear: 2028, isOver: false, result: 62, take: 20 };
const TARGETS = [
  { yearStart: "2028-04-01", year: "Apr 2028 to Mar 2029", target: null, open: true },
  { yearStart: "2027-04-01", year: "Apr 2027 to Mar 2028", target: 200000, open: true },
  { yearStart: "2026-04-01", year: "Apr 2026 to Mar 2027", target: 150000, open: false },
];

const show = (ui) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const argsOf = (calls, name) => calls.find((c) => c.name === name)?.args;
const line = (salesTarget) => {
  const calls = stubCommissionRpc({ salesTarget });
  show(<SalesTarget />);
  return calls;
};
const section = ({ bands = BANDS, salesTarget = { fullView: true, years: [], targets: TARGETS }, canEdit = true } = {}) => {
  vi.spyOn(salesTargetService, "getBands").mockResolvedValue(bands);
  const calls = stubCommissionRpc({ salesTarget });
  show(<SalesTargetSection canEdit={canEdit} />);
  return calls;
};

beforeEach(() => vi.restoreAllMocks());

describe("the sales target on the Commission page", () => {
  it("shows Sales the percentage and no amount, and on hover what counts and what it does", async () => {
    line({ fullView: false, years: [YEAR] });
    const region = await screen.findByRole("region", { name: "Sales target" });
    expect(region).toHaveTextContent("Sales target Apr 2027 to Mar 202862%");
    expect(region).not.toHaveTextContent("₱");
    fireEvent.focus(within(region).getByText("62%").closest("[tabindex]"));
    expect(await screen.findByText("If it stays here, this takes 20% off every Sales share on the May 2028 release.")).toBeInTheDocument();
    expect(screen.getByText(/Retail, lost, deleted and practice ones do not/)).toBeInTheDocument();
  });

  it("shows the full view the amounts, and a year whose target is not typed", async () => {
    line({ fullView: true, years: [{ ...YEAR, yearStart: "2028-04-01", year: "Apr 2028 to Mar 2029", result: null, take: null, target: null, sold: 10 }, { ...YEAR, target: 200000, sold: 125000 }] });
    expect(await screen.findByText("₱125,000.00 of ₱200,000.00")).toBeInTheDocument();
    expect(screen.getByText("Not typed yet")).toBeInTheDocument();
  });

  it.each([["someone with no Sales share", null], ["Sales while no target is typed", { fullView: false, years: [] }]])("shows %s nothing", async (_who, data) => {
    const calls = line(data);
    await waitFor(() => expect(argsOf(calls, "commission_sales_target")).toBeDefined());
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("says what a result does", () => {
    expect(deductionLine({ ...YEAR, isOver: true })).toBe("This takes 20% off every Sales share on the May 2028 release.");
    expect(deductionLine({ ...YEAR, result: 100, take: 0 })).toBe("The target is reached, so nothing is taken off the May 2028 release.");
    expect(deductionLine({ ...YEAR, result: 99, take: 0 })).toBe("At this result nothing is taken off the May 2028 release.");
    expect(deductionLine({ ...YEAR, take: null })).toMatch(/not typed yet/);
    expect(deductionLine({ ...YEAR, result: null, take: null })).toBe("No target is typed yet. The May 2028 release needs it.");
  });
});

describe("the targets on the Formula tab", () => {
  it("are typed per year by a Super Admin, but not after that year's release is approved", async () => {
    const calls = section();
    expect(await screen.findByText("₱150,000.00")).toBeInTheDocument();
    expect(screen.getByText("Used by the May 2027 release, so it can't change")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Type the sales target Apr 2026 to Mar 2027" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Type the sales target Apr 2028 to Mar 2029" }));
    const dialog = within(screen.getByRole("dialog", { name: "Sales target Apr 2028 to Mar 2029" }));
    const save = dialog.getByRole("button", { name: "Save target" });
    expect(save).toBeDisabled();
    type("Target amount", "0");
    expect(save).toBeDisabled();
    type("Target amount", "250000.5");
    expect(dialog.getByText("₱250,000.50")).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(argsOf(calls, "commission_set_sales_target")).toEqual({ p_year: "2028-04-01", p_target: 250000.5 }));
  });

  it("are read-only for the rest of the full view, and not there for anyone else, who still reads the table", async () => {
    section({ canEdit: false });
    expect(await screen.findByText("₱200,000.00")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("are not there for Sales", async () => {
    section({ canEdit: false, salesTarget: { fullView: false, years: [YEAR] } });
    expect(await screen.findByText("60% to 89%")).toBeInTheDocument();
    expect(screen.getByText("20% off")).toBeInTheDocument();
    expect(screen.getByText("100% and above")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sales target" })).not.toBeInTheDocument();
  });
});

describe("the deduction table on the Formula tab", () => {
  it("is empty until it is typed: rows end where the one above starts and the last one starts at 0", async () => {
    const calls = section({ bands: [] });
    expect(await screen.findByText(/The deduction table is not typed yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit the deduction table" }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(screen.getByText("to 99%")).toBeInTheDocument();
    type("Row 1, percent taken off", "50");
    expect(save).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    expect(save).toBeDisabled();
    type("Row 1, first percent", "60");
    type("Row 1, percent taken off", "20");
    expect(screen.getByText("to 59%")).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(argsOf(calls, "commission_set_sales_target_bands")).toEqual({ p_bands: [{ from: 60, to: 99, take: 20 }, { from: 0, to: 59, take: 50 }] }));
  });

  it("closes the gap when a row is removed", async () => {
    const calls = section();
    fireEvent.click(await screen.findByRole("button", { name: "Edit the deduction table" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove row 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(argsOf(calls, "commission_set_sales_target_bands")).toEqual({ p_bands: [BANDS[0], { from: 0, to: 89, take: 50 }] }));
  });

  it.each([
    [[{ from: "100", value: "1" }, { from: "0", value: "1" }], /from 1 to 99/],
    [[{ from: "0", value: "1" }, { from: "0", value: "1" }], /from 1 to 99/],
    [[{ from: "9.5", value: "1" }, { from: "0", value: "1" }], /from 1 to 99/],
    [[{ from: "50", value: "1" }, { from: "50", value: "1" }, { from: "0", value: "1" }], /50 is not below 50/],
    [[{ from: "0", value: "" }], /0 to 100 percent/],
    [[{ from: "0", value: "101" }], /0 to 100 percent/],
  ])("does not take %j", (rows, says) => expect(bandsFromRows(rows, DEDUCTION_TABLE).problem).toMatch(says));
});

describe("elsewhere", () => {
  it("the history says each change in words", async () => {
    const change = (id, subject, label, old_value, new_value) => ({ id, subject, label, old_value, new_value, created_at: "2027-04-02T03:00:00Z", actor: { name: "Ana First" } });
    vi.spyOn(commissionService, "listCommissionChanges").mockResolvedValue([
      change("1", "sales_target", "Sales target Apr 2027 to Mar 2028", [], [{ target: 200000 }]),
      change("2", "sales_target_bands", "Sales target deduction table", [{ from: 0, to: 99, take: 10 }], [{ from: 0, to: 99, take: 12.5 }]),
    ]);
    show(<ChangeHistory />);
    expect(await screen.findByText(/Sales target Apr 2027 to Mar 2028: not set → ₱200,000.00/)).toBeInTheDocument();
    expect(screen.getByText(/0% to 99% takes off 10% → 0% to 99% takes off 12.5%/)).toBeInTheDocument();
  });

  it.each(["sales_target", "sales_target_table"])("a release that waits for %s leads to the Formula tab", (kind) => {
    show(<OpenBeforeApproval release={{ coverageStart: "2027-10-01", open: [{ kind, text: "Type it." }] }} />);
    expect(screen.getByRole("link", { name: "Formula tab" })).toHaveAttribute("href", "/sors/commission?tab=formula");
  });
});
