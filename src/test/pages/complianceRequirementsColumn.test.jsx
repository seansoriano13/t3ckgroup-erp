import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";

import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc } from "@/test/msw/server";
import { db } from "@/test/db/store";
import { stubCostingMatrixRpcs } from "@/test/stubs/costingMatrixRpc";
import { makeEmployee, makeOpportunity } from "@/test/factories";
import TechnicalSheet from "@/components/technical/TechnicalSheet";

/**
 * The Compliance Requirements column on the S0 Evaluation sheet (#1582, spec #1579). Everyone who reads the sheet
 * sees each product's answer; only the named Compliance Officer (or a Super Admin) gets the controls. Who may
 * write is the database's (1582-compliance-officer.test.js); this proves the sheet offers the controls to the
 * right person, says "Compliance Requirements" and never "Compliance" alone for the column, and saves.
 */

let authUser;
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }));

describe("Compliance Requirements on the S0 Evaluation sheet", () => {
  let officer;
  let reader;
  let deal;
  let kindA;
  let retired;
  let component;

  const mount = (who, bands = []) => {
    authUser = { id: who.id, ...(who.is_super_admin ? { isSuperAdmin: true } : {}) };
    stubCostingMatrixRpcs({ tier: "participant", bands, actorId: who.id });
    renderWithProviders(<TechnicalSheet opportunityId={deal.id} />);
    return setupUser();
  };
  const stored = () => db.internal.rowsOf("costing_components").find((c) => c.id === component.id);

  beforeEach(() => {
    officer = makeEmployee({ name: "Ana Admin", sub_department: "Admin" });
    reader = makeEmployee({ name: "Grace Reader" });
    deal = makeOpportunity({ registered_by: officer.id, deal_owner_id: officer.id });
    const matrix = db.seed("costing_matrices", { opportunity_id: deal.id, compliance_officer_id: officer.id });
    const line = db.seed("costing_tender_lines", { matrix_id: matrix.id, position: 1, tender_specification: "Hose", quantity: 1 });
    component = db.seed("costing_components", { tender_line_id: line.id, position: 1, name: "Hose" });
    kindA = "11111111-1111-4111-8111-111111111111";
    retired = "22222222-2222-4222-8222-222222222222";
    stubRpc("costing_technical_list", () => []);
    stubRpc("costing_compliance_kinds", () => [
      { id: kindA, label: "DENR", sort: 1, active: true },
      { id: retired, label: "Old permit", sort: 2, active: false },
    ]);
    stubRpc("costing_set_supplier_answer", (args) => {
      const row = db.internal.rowsOf("costing_components").find((c) => c.id === args.p_component_id);
      Object.assign(row, { pr_answer: args.p_answer, pr_note: args.p_note });
      return row;
    });
    stubRpc("costing_set_compliance_requirements", (args) => {
      const row = db.internal.rowsOf("costing_components").find((c) => c.id === args.p_component_id);
      Object.assign(row, { cr_answer: args.p_answer, cr_kind_ids: args.p_kind_ids, cr_note: args.p_note });
      return row;
    });
  });

  it("shows Not answered to a reader, with no controls, under the full column name", async () => {
    mount(reader);
    const cell = await screen.findByTestId("compliance-requirements");
    expect(within(cell).getByText("Not answered")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Answer / })).not.toBeInTheDocument();
    expect(screen.getAllByText("Compliance Requirements").length).toBeGreaterThan(0);
    expect(screen.queryByText("Compliance", { exact: true })).not.toBeInTheDocument();
  });

  it("shows the kinds and the note a Compliance Officer picked, read-only for others", async () => {
    Object.assign(stored(), { cr_answer: "kinds", cr_kind_ids: [kindA, retired], cr_note: "Client asked for DENR" });
    mount(reader);
    const cell = await screen.findByTestId("compliance-requirements");
    expect(await within(cell).findByText("DENR")).toBeInTheDocument();
    expect(within(cell).getByText("Old permit")).toBeInTheDocument();
    expect(within(cell).getByText("Client asked for DENR")).toBeInTheDocument();
  });

  it("lets the Compliance Officer mark None needed", async () => {
    const user = mount(officer);
    await user.click(await screen.findByRole("button", { name: /^Answer Compliance Requirements/ }));
    await user.click(screen.getByRole("button", { name: "None needed" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(stored().cr_answer).toBe("none"));
  });

  it("offers only active kinds for a new answer and saves the picked ones", async () => {
    const user = mount(officer);
    await user.click(await screen.findByRole("button", { name: /^Answer Compliance Requirements/ }));
    await user.click(screen.getByRole("button", { name: "Needs kinds" }));
    expect(await screen.findByRole("checkbox", { name: "DENR" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Old permit/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "DENR" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(stored()).toMatchObject({ cr_answer: "kinds", cr_kind_ids: [kindA] }));
  });

  it("gives a Super Admin the controls too", async () => {
    mount({ ...reader, is_super_admin: true });
    expect(await screen.findByRole("button", { name: /^Answer Compliance Requirements/ })).toBeInTheDocument();
  });

  describe("Purchasing's answer for the supplier (#1589)", () => {
    beforeEach(() => {
      Object.assign(stored(), { cr_answer: "kinds", cr_kind_ids: [kindA] });
    });

    it("shows Supplier not asked yet to a reader, with no controls", async () => {
      mount(reader);
      const box = await screen.findByTestId("supplier-answer");
      expect(within(box).getByText("Supplier not asked yet")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Answer for the supplier/ })).not.toBeInTheDocument();
    });

    it("shows the answer and note to a reader", async () => {
      Object.assign(stored(), { pr_answer: "lacks", pr_note: "Only a quote, no certificate" });
      mount(reader);
      const box = await screen.findByTestId("supplier-answer");
      expect(within(box).getByText("Supplier doesn't have it")).toBeInTheDocument();
      expect(within(box).getByText("Only a quote, no certificate")).toBeInTheDocument();
    });

    it("shows no supplier answer on a product that needs no kinds", async () => {
      Object.assign(stored(), { cr_answer: "none", cr_kind_ids: [] });
      mount(reader);
      await screen.findByTestId("compliance-requirements");
      expect(screen.queryByTestId("supplier-answer")).not.toBeInTheDocument();
    });

    it("lets the Purchasing side pick Checking, Supplier has it or Supplier doesn't have it", async () => {
      const user = mount(reader, ["purchasing"]);
      await user.click(await screen.findByRole("button", { name: /^Answer for the supplier/ }));
      const picker = screen.getByRole("group", { name: /^Supplier answer for/ });
      expect(within(picker).getAllByRole("button").map((b) => b.textContent)).toEqual(["Supplier not asked yet", "Checking", "Supplier has it", "Supplier doesn't have it"]);
      await user.click(within(picker).getByRole("button", { name: "Supplier has it" }));
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(stored()).toMatchObject({ pr_answer: "has" }));
    });

    it("does not give the Compliance Officer the supplier controls", async () => {
      mount(officer);
      await screen.findByTestId("supplier-answer");
      expect(screen.queryByRole("button", { name: /^Answer for the supplier/ })).not.toBeInTheDocument();
    });
  });
});
