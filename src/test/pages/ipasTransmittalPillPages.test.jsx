import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import IpasDetailPage from "@/pages/purchasing/ipas/[id]";
import TransmittalPage from "@/pages/purchasing/transmittals/[id]";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubIpasRpcs } from "@/test/stubs/ipasRpc";
import { stubRoomyScreen } from "@/test/roomyScreen";
import { transmittalService } from "@/services/transmittalService";

/**
 * The Transmittal pill in the IPAS header and the Transmittal links in Your move (#1646): submitted slips only,
 * in number order, each opening that Transmittal's record window. A reader who may not open one reaches the
 * Transmittal page's own "not found, or not yours to see" block.
 */
const mockUser = vi.hoisted(() => ({ current: null }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser.current, isAuthLoading: false }) }));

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
        <Route path="/purchasing/transmittals/:id" element={<TransmittalPage />} />
        <Route path="/purchasing/ipas" element={<p>The IPAS list</p>} />
      </Routes>
    </MemoryRouter>,
  );
}


function slipOn(ipas, number, state = "warehouse_checking") {
  const slip = db.seed("transmittals", { number, state, origin: "purchasing", entity: "T3ck Trading", priority: "high", prepared_by: mockUser.current.id, prepared_on: "2026-12-01", submitted_at: state === "draft" ? null : "2026-12-02T01:00:00.000Z" });
  db.seed("transmittal_lines", { transmittal_id: slip.id, position: 1, kind: "po_line", ipas_id: ipas.id, odoo_po_line_id: 1, description: "Cutter", quantity: 1 });
  return slip;
}
const pill = () => screen.getByText("Transmittal", { selector: "span" });

describe("the Transmittal pill on the IPAS record", () => {
  beforeEach(() => {
    stubRoomyScreen();
    const purchaser = makeEmployee({ name: "Buyer", accessRights: { purchasing: "full" } });
    mockUser.current = purchaser;
    stubIpasRpcs({ actorId: purchaser.id });
  });

  afterEach(() => vi.restoreAllMocks());

  it("links one submitted Transmittal to its record window", async () => {
    const row = ipasRow();
    const slip = slipOn(row, "TG03-0012");
    renderDetail(row.id);

    const link = await within(await screen.findByRole("dialog", { name: /TGIPAS_050/ })).findAllByRole("link", { name: "TG03-0012" });
    expect(link[0]).toHaveAttribute("href", `/purchasing/transmittals/${slip.id}`);
    expect(pill()).toBeInTheDocument();
  });

  it("lists several in number order, here and in the Raise a Transmittal step", async () => {
    const row = ipasRow();
    slipOn(row, "TG03-0020");
    slipOn(row, "TG03-0012");
    renderDetail(row.id);

    await screen.findByRole("dialog", { name: /TGIPAS_050/ });
    const links = await screen.findAllByRole("link", { name: /^TG03-/ });
    expect(links.map((link) => link.textContent).slice(0, 2)).toEqual(["TG03-0012", "TG03-0020"]);
    const step = await screen.findByTestId("ipas-journey-transmittal");
    expect(within(step).getAllByRole("link").map((link) => link.textContent)).toEqual(["TG03-0012", "TG03-0020"]);
  });

  it("shows no Transmittal pill when the IPAS only has a draft", async () => {
    const row = ipasRow();
    slipOn(row, "TG03-0099", "draft");
    renderDetail(row.id);

    await screen.findByRole("dialog", { name: /TGIPAS_050/ });
    expect(screen.queryByRole("link", { name: /^TG03-/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Transmittal", { selector: "span" })).not.toBeInTheDocument();
  });

  it("takes a reader who may not open the Transmittal to its not-found block", async () => {
    const row = ipasRow();
    slipOn(row, "TG03-0012");
    vi.spyOn(transmittalService, "get").mockResolvedValue(null);
    const user = setupUser();
    renderDetail(row.id);

    await user.click((await screen.findAllByRole("link", { name: "TG03-0012" }))[0]);

    expect(await screen.findByText(/Not found, or not yours to see/)).toBeInTheDocument();
  });
});
