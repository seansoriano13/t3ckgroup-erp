import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { renderWithProviders, setupUser } from "@/test/support";

import TransmittalForm from "./TransmittalForm";

vi.mock("@/services/transmittalService", () => ({
  transmittalService: {
    pickablePoLines: vi.fn(async () => [
      { ipasId: "i1", ipasNumber: "TGIPAS_049", poNumber: "P02552", odooPoLineId: 1, productName: "Cutter", quantity: 4, left: 0, unit: "pcs", entity: "T3ck Trading", sors: [] },
    ]),
  },
}));
vi.mock("@/services/ipasService", () => ({ ipasService: { listOptions: vi.fn(async () => []) } }));
vi.mock("@/services/companyService", () => ({ companyService: { getCompanies: vi.fn(async () => [{ name: "T3CK Trading" }]) } }));

const draft = {
  id: "t1",
  state: "draft",
  origin: "purchasing",
  checkWarehouse: true,
  checkTechnical: false,
  priority: "high",
  entity: "T3CK Trading",
  products: [],
  references: [],
  lines: [{ id: "l1", kind: "po_line", ipasId: "i1", ipasNumber: "TGIPAS_049", poNumber: "P02552", odooPoLineId: 1, description: "Cutter", unit: "pcs", quantity: 4 }],
};

/** I3: the picker counts the draft's own stored line, so taking it off and on again looked over. */
describe("a reopened draft's own P0 lines", () => {
  it("shows them as still left, and asks for no remark when one is put back", async () => {
    const user = setupUser();
    renderWithProviders(<MemoryRouter><TransmittalForm existing={draft} /></MemoryRouter>);

    const pick = await screen.findByRole("button", { name: /Cutter/, pressed: true });
    expect(pick).toHaveTextContent(/4 of 4 left/);

    await user.click(pick);
    await user.click(await screen.findByRole("button", { name: /Cutter/, pressed: false }));

    // Given back once: filling 8 of a line of 4 would mean the slip's own 4 were counted twice.
    expect(screen.getByLabelText("Quantity")).toHaveValue(4);
    expect(screen.queryByText(/more than this P0 line has left/)).toBeNull();
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled();
  });
});
