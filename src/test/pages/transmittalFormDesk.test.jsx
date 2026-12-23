import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";

import TransmittalForm from "@/components/transmittals/TransmittalForm";
import { MemoryRouter } from "react-router";
import { renderWithProviders, setupUser } from "@/test/support";

const service = vi.hoisted(() => ({ pickablePoLines: vi.fn(), poLinesOfIpas: vi.fn(), create: vi.fn(), submit: vi.fn() }));
vi.mock("@/services/transmittalService", () => ({ transmittalService: service }));
vi.mock("@/services/ipasService", () => ({ ipasService: { listOptions: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/services/companyService", () => ({
  companyService: { getCompanies: vi.fn().mockResolvedValue([{ name: "T3CK Trading" }]) },
}));

const pick = (id, name) => ({
  ipasId: "i1",
  ipasNumber: "TGIPAS_049",
  poNumber: "P02552",
  odooPoLineId: id,
  productName: name,
  quantity: 4,
  unit: "pcs",
  entity: "T3ck Trading",
  sors: [{ id: "s1", sales_reference: "SOR-1" }],
});

/** The Transmittal form's two panes (#252): live P0 lines on the left, the slip on the right. */
describe("Transmittal form, P0 lines beside the slip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.pickablePoLines.mockResolvedValue([pick(1, "Cutter"), pick(2, "Blade")]);
  });

  it("puts a clicked P0 line on the slip, fills Company and Project from it, and takes it off on a second click", async () => {
    const user = setupUser();
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    await user.click(await screen.findByRole("button", { name: /Cutter/ }));

    expect(screen.getByText("On the slip · 1")).toBeInTheDocument();
    // Quantity and unit come from the PO; the one project is already chosen.
    expect(screen.getByLabelText("Quantity")).toHaveValue(4);
    expect(screen.getByRole("button", { name: "SOR-1", pressed: true })).toBeInTheDocument();
    // Company follows the PO.
    expect(screen.getByText(/t3ck trading/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Cutter/, pressed: true }));
    expect(screen.queryByText("On the slip · 1")).not.toBeInTheDocument();
  });

  it("adds every line of a PO at once when its number is typed", async () => {
    const user = setupUser();
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    await user.type(await screen.findByLabelText("Find a P0 line"), "P02552");
    await user.click(await screen.findByRole("button", { name: /Add all 2 lines of P02552/ }));

    expect(screen.getByText("On the slip · 2")).toBeInTheDocument();
  });

  it("adds what was typed as a typed line when nothing on a PO matches", async () => {
    const user = setupUser();
    service.pickablePoLines.mockResolvedValue([]);
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    await user.type(await screen.findByLabelText("Find a P0 line"), "Spare cable");
    await user.click(await screen.findByRole("button", { name: /Add “Spare cable” as a typed line/ }));

    await waitFor(() => expect(screen.getByLabelText("Description")).toHaveValue("Spare cable"));
  });

  it("ticks both Warehouse and TCA Technical under Checking on a new slip", async () => {
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    expect(await screen.findByText("Warehouse + TCA Technical")).toBeInTheDocument();
  });

  it("lists everything still missing for Submit, not only the first", async () => {
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    const strip = await screen.findByRole("status");
    expect(strip).toHaveTextContent("things left before Submit");
    expect(strip).toHaveTextContent("Add at least one line");
    expect(strip).toHaveTextContent("Pick an origin");
    expect(strip).toHaveTextContent("Pick a priority");
  });
});

/** What a P0 line has left (#1126): the picker shows it, and a line over it asks for a remark. */
describe("Transmittal form, what is left of a P0 line", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.pickablePoLines.mockResolvedValue([
      { ...pick(1, "Cutter"), quantity: 5, left: 0 },
      { ...pick(2, "Blade"), quantity: 5, left: 2 },
    ]);
  });

  it("shows left on each line, and a line with nothing left is still added", async () => {
    const user = setupUser();
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    const labels = await screen.findAllByTestId("pick-left");
    expect(labels.map((l) => l.textContent)).toEqual(["0 of 5 left", "2 of 5 left"]);

    await user.click(await screen.findByRole("button", { name: /Cutter/ }));
    expect(screen.getByText("On the slip · 1")).toBeInTheDocument();
  });

  it("fills in what is left, not what was ordered, so a short delivery's rest raises no warning", async () => {
    const user = setupUser();
    service.pickablePoLines.mockResolvedValue([{ ...pick(1, "Cutter"), quantity: 512, left: 511 }]);
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    await user.click(await screen.findByRole("button", { name: /Cutter/ }));

    expect(screen.getByLabelText("Quantity")).toHaveValue(511);
    expect(screen.queryByText(/more than this P0 line has left/)).toBeNull();
  });

  it("fills in what is left for Add all and for Fill from an IPAS too", async () => {
    const user = setupUser();
    const picks = [
      { ...pick(1, "Cutter"), quantity: 5, left: 3 },
      { ...pick(2, "Blade"), quantity: 5, left: 2 },
    ];
    service.pickablePoLines.mockResolvedValue(picks);
    service.poLinesOfIpas.mockResolvedValue(picks);
    const { unmount } = renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);
    await user.type(await screen.findByLabelText("Find a P0 line"), "P02552");
    await user.click(await screen.findByRole("button", { name: /Add all 2 lines of P02552/ }));
    expect(screen.getAllByLabelText("Quantity").map((q) => q.value)).toEqual(["3", "2"]);
    unmount();

    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);
    await user.type(await screen.findByLabelText("IPAS number"), "TGIPAS_049");
    await user.click(screen.getByRole("button", { name: /Fill lines/ }));
    await waitFor(() => expect(screen.getAllByLabelText("Quantity").map((q) => q.value)).toEqual(["3", "2"]));
  });

  it("keeps what is left out of the part of the row that is cut off when the item name is long", async () => {
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    const [label] = await screen.findAllByTestId("pick-left");
    expect(label.closest(".truncate")).toBeNull();
    expect(label).toHaveClass("shrink-0");
  });

  it("asks for a remark on a line over what is left, and Submit waits for it", async () => {
    const user = setupUser();
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    await user.click(await screen.findByRole("button", { name: /Cutter/ }));
    expect(screen.getByText(/5 more than this P0 line has left/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Add a remark on each line that is more than what is left");

    await user.type(screen.getByLabelText("Remark"), "Replaces the NA unit");
    expect(screen.getByRole("status")).not.toHaveTextContent("Add a remark");
  });

  it("says a quantity is more than 0, and refuses 2.5 pcs", async () => {
    const user = setupUser();
    renderWithProviders(<MemoryRouter><TransmittalForm /></MemoryRouter>);

    await user.click(await screen.findByRole("button", { name: /Blade/ }));
    const quantity = screen.getByLabelText("Quantity");
    await user.clear(quantity);
    await user.type(quantity, "-3");
    expect(screen.getByRole("alert")).toHaveTextContent("A quantity is more than 0.");

    await user.clear(quantity);
    await user.type(quantity, "2.5");
    expect(screen.getByRole("alert")).toHaveTextContent("pcs takes a whole number.");
  });
});
