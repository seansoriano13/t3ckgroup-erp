import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import toast from "react-hot-toast";
import { renderWithProviders, setupUser } from "@/test/support";

import TransmittalForm from "./TransmittalForm";
import { transmittalService } from "@/services/transmittalService";

vi.mock("react-hot-toast", () => {
  const toast = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() });
  return { default: toast };
});
vi.mock("@/services/transmittalService", () => ({
  transmittalService: { create: vi.fn(), submit: vi.fn(), pickablePoLines: vi.fn() },
}));
vi.mock("@/services/ipasService", () => ({ ipasService: { listOptions: vi.fn(async () => []), findByNumber: vi.fn() } }));
vi.mock("@/services/companyService", () => ({ companyService: { getCompanies: vi.fn(async () => [{ name: "T3CK Trading" }]) } }));

const line = {
  ipasId: "i1",
  ipasNumber: "TGIPAS_049",
  poNumber: "P02552",
  odooPoLineId: 1,
  productName: "Cutter",
  quantity: 4,
  left: 4,
  unit: "pcs",
  entity: "T3ck Trading",
  sors: [{ id: "s1", sales_reference: "SOR-1" }],
};

/** I4: a new slip whose Submit fails is already saved; a second Submit must not raise another slip. */
describe("Submit fails on a new slip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transmittalService.pickablePoLines.mockResolvedValue([line]);
    transmittalService.create.mockResolvedValue({ id: "new-1", number: "TG03_0042", warnings: [] });
    transmittalService.submit.mockRejectedValue(new Error("Nobody is on the Warehouse list yet."));
  });

  it("leaves for the saved draft and says so, so it is created once", async () => {
    const onSaved = vi.fn();
    const user = setupUser();
    renderWithProviders(
      <MemoryRouter>
        <TransmittalForm defaultOrigin="purchasing" onSaved={onSaved} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: /Cutter/ }));
    await user.click(screen.getByRole("button", { name: /Priority/ }));
    await user.click(await screen.findByRole("option", { name: /High/ }).catch(() => screen.findByRole("button", { name: /High/ })));
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/TG03_0042 is saved as a draft, but it could not be submitted: .*Nobody is on the Warehouse list/)));
    expect(onSaved).toHaveBeenCalledWith("new-1", expect.anything());
    expect(transmittalService.create).toHaveBeenCalledTimes(1);
  });
});
