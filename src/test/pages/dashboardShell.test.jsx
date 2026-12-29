/**
 * Issue #440 — the Dashboard and Retail are Report-type Pages on PageShell:
 * the time range sits in the header, no gradient summary cards remain, and the
 * Dashboard's top card (personalised from the Profile) sits above the
 * standard layout.
 */
import { screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Dashboard from "@/pages/index";
import RetailPage from "@/pages/retail/index";
import { renderWithProviders } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { approvalService } from "@/services/approvalService";
import { opportunityService } from "@/services/opportunityService";

const mockUser = vi.hoisted(() => ({ current: null }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false }),
}));

const headerOf = (heading) => heading.closest("div.border-b");
const noGradient = (container) =>
  expect(container.innerHTML).not.toMatch(/bg-linear|bg-gradient|\bfrom-|blur-/);

describe("Dashboard on PageShell", () => {
  beforeEach(() => {
    mockUser.current = {
      ...makeEmployee({ name: "Dana Reyes" }),
      dashboardQuote: "Steady wins.",
    };
  });

  const renderDashboard = () =>
    renderWithProviders(
      <MemoryRouter initialEntries={["/"]}>
        <Dashboard />
      </MemoryRouter>,
    );

  it("opens with one card: greeting from the Profile, then what waits, above the page header", async () => {
    renderDashboard();

    const greeting = await screen.findByText("Hi Dana");
    expect(screen.getByText("Steady wins.")).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: /Private\s*Workflow/ });
    expect(
      Boolean(greeting.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });

  it("says nothing is waiting only once every count has arrived", async () => {
    // The in-memory database has neither the engine list nor the lost SORs to try again (#1985), so both are answered here.
    vi.spyOn(approvalService, "waitingForMe").mockResolvedValue([]);
    vi.spyOn(opportunityService, "getTryAgainDue").mockResolvedValue([]);
    renderDashboard();

    expect(screen.queryByText("Nothing is waiting on you right now.")).toBeNull();
    expect(await screen.findByText("Nothing is waiting on you right now.")).toBeInTheDocument();
  });

  it("puts the time range in the header, inline rather than floating", async () => {
    const { container } = renderDashboard();

    const header = headerOf(await screen.findByRole("heading", { name: /Private\s*Workflow/ }));
    expect(within(header).getByText("Month")).toBeInTheDocument();
    expect(container.ownerDocument.querySelector(".fixed")).toBeNull();
    noGradient(container);
  });

  it("tells HR its figures are the whole company's, not their own tasks", async () => {
    mockUser.current = makeEmployee({ name: "Dana Reyes", accessRights: { hr: "full" } });
    renderDashboard();

    const header = headerOf(await screen.findByRole("heading", { name: /Accomplishment\s*Report/ }));
    expect(within(header).getByText("How the whole company's tasks stand")).toBeInTheDocument();
    expect(screen.queryByText("Your own tasks and deals")).toBeNull();
  });
});

describe("Retail on PageShell", () => {
  it("puts the time range in the header and shows no gradient cards", async () => {
    mockUser.current = makeEmployee({ name: "Sean", accessRights: { super_admin: "full" } });
    const { container } = renderWithProviders(
      <MemoryRouter initialEntries={["/retail"]}>
        <RetailPage />
      </MemoryRouter>,
    );

    const header = headerOf(await screen.findByRole("heading", { name: /Retail/ }));
    expect(within(header).getByRole("tab", { name: "3 months" })).toBeInTheDocument();
    expect(await screen.findByText("Order Income", {}, { timeout: 5000 })).toBeInTheDocument();
    noGradient(container);
  });
});
