import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import IpasDetailPage from "@/pages/purchasing/ipas/[id]";
import RecordTrail from "@/components/record/RecordTrail";
import { RecordBackButton } from "@/components/record/recordBack";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubRpc } from "@/test/msw/server";
import { stubIpasRpcs } from "@/test/stubs/ipasRpc";
import { stubRoomyScreen } from "@/test/roomyScreen";

/**
 * The accreditation badge in the IPAS header (#1552): Accredited, Expired or Not accredited for the
 * IPAS's Odoo supplier. A warning only; the reason is hover text, and a failed lookup shows nothing.
 */

const mockUser = vi.hoisted(() => ({ current: null }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser.current, isAuthLoading: false }) }));

const SUPPLIER = { id: 5, name: "Harbor Trading", contact: null };

function ipasRow(supplier = SUPPLIER) {
  return db.seed("ipas", {
    number: "TGIPAS_050",
    po_number: "P00050",
    priority: "high",
    source: "local",
    purpose: "inventory",
    odoo_copy: {
      po: { id: 1, name: "P00050", state: "purchase", company: "Sample Co", company_id: 1, currency: "Php", origin: null, partner_ref: null },
      supplier,
      lines: [],
      receipts: { status: "pending", done: 0, total: 1 },
      bills: { count: 0, draft: 0 },
    },
    odoo_fetched_at: "2026-10-13T02:00:00.000Z",
    state: "open",
    status: "order_draft",
  });
}

function Record() {
  const location = useLocation();
  return (
    <>
      <p>The accreditation record {location.pathname}</p>
      <RecordBackButton />
    </>
  );
}

function renderDetail(id) {
  return renderWithProviders(
    <MemoryRouter initialEntries={[`/purchasing/ipas/${id}`]}>
      <Routes>
        <Route path="/purchasing/ipas/:id" element={<IpasDetailPage />} />
        <Route path="/purchasing/accreditations/:id" element={<Record />} />
      </Routes>
      <RecordTrail />
    </MemoryRouter>,
  );
}

const record = () => screen.findByRole("dialog", { name: /TGIPAS_050/ });

describe("the accreditation pill on the IPAS record", () => {
  let asked;
  const answer = (badge) => stubRpc("accreditation_ipas_badge", (args) => (asked.push(args), badge));

  beforeEach(() => {
    stubRoomyScreen();
    asked = [];
    mockUser.current = makeEmployee({ name: "Buyer", accessRights: { purchasing: "full" } });
    stubIpasRpcs({ actorId: mockUser.current.id });
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["accredited", "2027-03-05", "Accredited", /Valid until Mar 5, 2027/],
    ["expired", "2026-10-01", "Expired", /ran out on Oct 1, 2026.*nothing is blocked/i],
    ["not_accredited", null, "Not accredited", /no approved accreditation.*nothing is blocked/i],
  ])("shows %s, with the reason on hover only", async (state, validUntil, words, reason) => {
    const row = ipasRow();
    answer({ state, valid_until: validUntil, accreditation_id: null });
    const user = setupUser();
    renderDetail(row.id);

    const badge = await within(await record()).findByText(words);
    expect(asked).toEqual([{ p_ipas_id: row.id }]);
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    // No record to open for someone who cannot read accreditations.
    expect(screen.queryByRole("link", { name: words })).not.toBeInTheDocument();

    await user.hover(badge);
    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  it("says Renewing and since when, and on hover that the new papers are being checked", async () => {
    const row = ipasRow()
    answer({ state: "expired", renewing: true, renewing_since: "2026-10-05", valid_until: "2026-10-01", accreditation_id: null })
    const user = setupUser()
    renderDetail(row.id)

    await user.hover(await within(await record()).findByText("Renewing since Oct 5, 2026"))
    expect(await screen.findByText(/New papers were sent and are being checked/)).toBeInTheDocument()
  })

  it("opens the accreditation record for a reader, and Back there returns to the IPAS", async () => {
    const row = ipasRow();
    answer({ state: "accredited", valid_until: "2027-03-05", accreditation_id: "acc-1" });
    const user = setupUser();
    renderDetail(row.id);

    await user.click(await within(await record()).findByRole("link", { name: "Accredited" }));
    expect(screen.getByText("The accreditation record /purchasing/accreditations/acc-1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Back to IPAS/ }));
    expect(await record()).toBeInTheDocument();
  });

  it("shows no badge, and asks nothing, when the IPAS has no Odoo supplier", async () => {
    const row = ipasRow(null);
    answer({ state: "not_accredited" });
    renderDetail(row.id);

    await record();
    expect(screen.queryByText(/accredited|expired/i)).not.toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  it("shows no badge when the lookup fails, and the record still works", async () => {
    const row = ipasRow();
    let failed = false;
    stubRpc("accreditation_ipas_badge", () => {
      failed = true;
      throw new Error("lookup down");
    });
    renderDetail(row.id);

    const dialog = await record();
    await waitFor(() => expect(failed).toBe(true));
    expect(within(dialog).queryByText(/accredited|expired/i)).not.toBeInTheDocument();
    expect(within(dialog).getByText("Open")).toBeInTheDocument();
  });
});
