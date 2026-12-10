import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import IpasDetailPage from "@/pages/purchasing/ipas/[id]";
import PmsPage from "@/pages/purchasing/pms/[id]";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee, makeOpportunity } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubRpc } from "@/test/msw/server";
import { stubIpasRpcs } from "@/test/stubs/ipasRpc";
import { stubRoomyScreen } from "@/test/roomyScreen";
import { opportunityService } from "@/services/opportunityService";

/**
 * The SOR pill in the IPAS header (#1645): each S0 number links to that SOR's PMS file, Close there returns
 * to the IPAS, and a reader who may not open the SOR reaches the PMS page's own "not found" block.
 */

const mockUser = vi.hoisted(() => ({ current: null }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser.current, isAuthLoading: false }) }));
vi.mock("@/components/sor/modal/PmsSections", () => ({
  default: ({ opportunityId }) => <div data-testid="pms-sections">{opportunityId}</div>,
}));

function ipasRow(overrides = {}) {
  return db.seed("ipas", {
    number: "TGIPAS_050",
    po_number: "P02552",
    priority: "high",
    source: "local",
    purpose: "project",
    odoo_copy: {
      po: { id: 1, name: "P02552", state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: "S07920 Capas", partner_ref: null },
      supplier: { id: 5, name: "Scorpe Technologies", contact: null },
      lines: [],
      receipts: { status: "pending", done: 0, total: 1 },
      bills: { count: 0, draft: 0 },
    },
    odoo_fetched_at: "2026-10-13T02:00:00.000Z",
    state: "open",
    status: "order_draft",
    ...overrides,
  });
}

function renderDetail(id) {
  return renderWithProviders(
    <MemoryRouter initialEntries={[`/purchasing/ipas/${id}`]}>
      <Routes>
        <Route path="/purchasing/ipas/:id" element={<IpasDetailPage />} />
        <Route path="/purchasing/pms/:id" element={<PmsPage />} />
        <Route path="/purchasing/ipas" element={<p>The IPAS list</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const header = () => screen.getAllByRole("dialog").find((dialog) => dialog.dataset.modalShell === "record");

describe("the SOR pill on the IPAS record", () => {
  let purchaser, salesperson;

  beforeEach(() => {
    stubRoomyScreen();
    purchaser = makeEmployee({ name: "Buyer", has_purchasing_flow: true });
    salesperson = makeEmployee({ name: "Sales Person" });
    mockUser.current = purchaser;
    stubIpasRpcs({ actorId: purchaser.id });
  });

  afterEach(() => vi.restoreAllMocks());

  it("links the S0 number to the SOR's PMS file, and Close there returns to the IPAS", async () => {
    const sor = makeOpportunity({ registered_by: salesperson.id, sales_reference: "S07920", project_title: "Capas LGU" });
    const row = ipasRow();
    db.seed("ipas_sors", { ipas_id: row.id, opportunity_id: sor.id });
    const user = setupUser();
    renderDetail(row.id);

    const link = await within(await screen.findByRole("dialog", { name: /TGIPAS_050/ })).findByRole("link", { name: "S07920" });
    expect(link).toHaveAttribute("href", `/purchasing/pms/${sor.id}`);

    await user.click(link);
    expect(await screen.findByTestId("pms-sections")).toHaveTextContent(sor.id);

    await user.click(screen.getByRole("button", { name: /^Close/ }));
    expect(await screen.findByRole("link", { name: "S07920" })).toBeInTheDocument();
    expect(screen.queryByTestId("pms-sections")).not.toBeInTheDocument();
  });

  it("gives an IPAS that serves several SORs one link each", async () => {
    const first = makeOpportunity({ registered_by: salesperson.id, sales_reference: "S07920", project_title: "Capas LGU" });
    const second = makeOpportunity({ registered_by: salesperson.id, sales_reference: "S07921", project_title: "Tarlac Depot" });
    const row = ipasRow();
    db.seed("ipas_sors", { ipas_id: row.id, opportunity_id: first.id });
    db.seed("ipas_sors", { ipas_id: row.id, opportunity_id: second.id });
    renderDetail(row.id);

    const one = await screen.findByRole("link", { name: "S07920" });
    const two = await screen.findByRole("link", { name: "S07921" });
    expect(one).toHaveAttribute("href", `/purchasing/pms/${first.id}`);
    expect(two).toHaveAttribute("href", `/purchasing/pms/${second.id}`);
  });

  it("shows no SOR pill for an IPAS with no SOR", async () => {
    const row = ipasRow({ purpose: "inventory" });
    renderDetail(row.id);

    await screen.findByRole("dialog", { name: /TGIPAS_050/ });
    expect(screen.queryByText("SOR", { selector: "span" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^S0/ })).not.toBeInTheDocument();
  });

  it("takes a reader who may not open the SOR to the PMS page's not-found block", async () => {
    const sor = makeOpportunity({ registered_by: salesperson.id, sales_reference: "S07920" });
    const row = ipasRow();
    db.seed("ipas_sors", { ipas_id: row.id, opportunity_id: sor.id });
    vi.spyOn(opportunityService, "getOpportunityById").mockResolvedValue(null);
    stubRpc("costing_matrix_header", null);
    const user = setupUser();
    renderDetail(row.id);

    await user.click(await screen.findByRole("link", { name: "S07920" }));

    expect(await screen.findByTestId("record-not-found")).toHaveTextContent(/Not found, or not yours to see/);
    expect(screen.queryByTestId("pms-sections")).not.toBeInTheDocument();
  });
});
