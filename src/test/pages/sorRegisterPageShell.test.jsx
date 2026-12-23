/**
 * Issue #437 — the SOR Register is a Register-type Page on PageShell, full-width.
 * The display toggle (List / Board / Overview / Deleted) and the one main
 * action ("Register SOR") sit in the header; nothing floats.
 */
import { screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OpportunitiesPage from "@/pages/sors/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { stubRpc } from "@/test/msw/server";
import { opportunityService } from "@/services/opportunityService";

const mockUser = vi.hoisted(() => ({ current: null }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false }),
}));

// The modal has its own suite; here it only has to say whether it opened.
vi.mock("@/components/sor/OpportunityFormModal", () => ({
  default: ({ isOpen, opportunity }) =>
    isOpen && !opportunity ? <div role="dialog">Register SOR form</div> : null,
}));

vi.mock("@/components/sor/DeletedOpportunitiesView", () => ({
  default: () => <div>Deleted SORs body</div>,
}));

const renderRegister = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={["/sors"]}>
      <OpportunitiesPage />
    </MemoryRouter>,
  );

describe("SORS opens on My work", () => {
  beforeEach(() => {
    localStorage.clear();
    // My work's own reads; nobody here was called into anything.
    stubRpc("sor_my_deal_team_sor_ids", () => []);
    stubRpc("sor_my_sors_facets", () => []);
  });

  it("opens a first visit on My work, with the register's views one click away", async () => {
    mockUser.current = { ...makeEmployee({ name: "Sales Sam" }), accessRights: { sales: "full" } };
    renderRegister();

    expect(await screen.findByRole("tab", { name: /^My work/i, selected: true })).toBeInTheDocument();
    expect(await screen.findByText(/Nothing on an SOR needs you/i)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^List/i })).toBeInTheDocument();
  });

  it("remembers the List for someone who last used it", async () => {
    mockUser.current = { ...makeEmployee({ name: "Sales Sam" }), accessRights: { sales: "full" } };
    localStorage.setItem("opportunitiesView", "list");
    renderRegister();

    expect(await screen.findByRole("tab", { name: /^List/i, selected: true })).toBeInTheDocument();
  });

  // Hotfix 2026-12-09: My work was read on every visit, whatever view was showing.
  it("does not read My work while another view is showing, and reads it once it is chosen", async () => {
    mockUser.current = { ...makeEmployee({ name: "Sales Sam" }), accessRights: { sales: "full" } };
    localStorage.setItem("opportunitiesView", "list");
    const getMySors = vi.spyOn(opportunityService, "getMySors");
    renderRegister();

    expect(await screen.findByRole("tab", { name: /^List/i, selected: true })).toBeInTheDocument();
    expect(getMySors).not.toHaveBeenCalled();

    await setupUser().click(screen.getByRole("tab", { name: /^My work/i }));
    expect(await screen.findByText(/Nothing on an SOR needs you/i)).toBeInTheDocument();
    expect(getMySors).toHaveBeenCalledTimes(1);
  });

  it("gives someone without register access only My work: no views, no Register SOR", async () => {
    mockUser.current = makeEmployee({ name: "Engineer Eve" });
    // Even a saved List does not open the register for them.
    localStorage.setItem("opportunitiesView", "list");
    renderRegister();

    expect(await screen.findByText(/Nothing on an SOR needs you/i)).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^List/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /register sor/i })).toBeNull();
  });
});

describe("SOR Register on PageShell", () => {
  beforeEach(() => {
    mockUser.current = { ...makeEmployee({ name: "Reg Ister" }), accessRights: { sales: "full" } };
    localStorage.clear();
    localStorage.setItem("opportunitiesView", "list");
  });

  it("renders through PageShell, full-width", async () => {
    renderRegister();

    const body = await screen.findByTestId("page-body");
    const frame = body.parentElement;
    expect(frame.className).toContain("max-w-full");
    expect(screen.getByRole("heading", { name: /SOR\s*Register/ })).toBeInTheDocument();
  });

  it("puts Register SOR in the header as the standard button, not floating", async () => {
    const user = setupUser();
    renderRegister();

    const header = (await screen.findByRole("heading", { name: /SOR\s*Register/ })).closest(
      "div.border-b",
    );
    const button = within(header).getByRole("button", { name: /register sor/i });
    expect(button.className).toContain("h-8");
    expect(document.querySelector(".fixed")).toBeNull();

    await user.click(button);
    expect(await screen.findByText("Register SOR form")).toBeInTheDocument();
  });

  it("keeps the display toggle in the header and switches to Deleted", async () => {
    const user = setupUser();
    renderRegister();

    const header = (await screen.findByRole("heading", { name: /SOR\s*Register/ })).closest(
      "div.border-b",
    );
    expect(within(header).getByRole("tab", { name: /^List/i, selected: true })).toBeInTheDocument();
    expect(within(header).getByRole("tab", { name: /^Board/i })).toBeInTheDocument();
    expect(within(header).getByRole("tab", { name: /^Overview/i })).toBeInTheDocument();

    await user.click(within(header).getByRole("tab", { name: /^Deleted/i }));
    expect(await screen.findByText("Deleted SORs body")).toBeInTheDocument();
  });

  it("draws the one-line filter row in the toolbar slot on List, and only the search on Deleted", async () => {
    const user = setupUser();
    renderRegister();

    const toolbar = await screen.findByTestId("page-toolbar");
    expect(within(toolbar).getByPlaceholderText(/search number/i)).toBeInTheDocument();
    expect(within(toolbar).getByText("Filters")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^Deleted/i }));
    const deletedToolbar = await screen.findByTestId("page-toolbar");
    expect(within(deletedToolbar).getByPlaceholderText(/search number/i)).toBeInTheDocument();
    expect(within(deletedToolbar).queryByText("Filters")).toBeNull();
  });
});

describe("View only on Sales (#1850)", () => {
  const viewer = () => ({ ...makeEmployee({ name: "Viewer Vic" }), accessRights: { sales: "view" } });
  const full = () => ({ ...viewer(), accessRights: { sales: "full" } });
  const registerButton = () => screen.queryByRole("button", { name: /register sor/i });
  const page = () => (
    <MemoryRouter initialEntries={["/sors"]}>
      <OpportunitiesPage />
    </MemoryRouter>
  );

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("opportunitiesView", "list");
    stubRpc("sor_my_deal_team_sor_ids", () => []);
    stubRpc("sor_my_sors_facets", () => []);
    vi.spyOn(opportunityService, "getOpportunities").mockResolvedValue([]);
  });

  it("opens List, Board and Overview with no Register SOR, and an empty state that offers none", async () => {
    mockUser.current = viewer();
    renderWithProviders(page());

    expect(await screen.findByText("No SORs registered yet")).toBeInTheDocument();
    for (const name of [/^List/i, /^Board/i, /^Overview/i]) {
      expect(screen.getByRole("tab", { name })).toBeInTheDocument();
    }
    expect(registerButton()).toBeNull();
    expect(screen.queryByText(/register a lead/i)).toBeNull();
  });

  it("follows a move between View only and Full access while the page is open", async () => {
    mockUser.current = full();
    const { rerender } = renderWithProviders(page());
    await setupUser().click(registerButton());
    expect(screen.getByRole("dialog")).toHaveTextContent("Register SOR form");

    mockUser.current = viewer();
    rerender(page());
    expect(registerButton()).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    mockUser.current = full();
    rerender(page());
    expect(registerButton()).toBeInTheDocument();
  });
});
