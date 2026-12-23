import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import * as AuthContext from "../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";
import { pgrstError } from "@/test/db/schema";
import { pesosIn, sorCommissionView } from "@/test/stubs/sorCommissionView";
import SorCommission from "./SorCommission";

let width;
vi.mock("./dial/useElementWidth", () => ({ useElementWidth: () => [() => {}, width] }));

const WIDE = 1000;
const NARROW = 360;
const Where = () => <p>{useLocation().pathname + useLocation().search}</p>;

async function show(viewer, options) {
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: viewer } });
  const calls = stubCommissionRpc({ sorView: sorCommissionView(viewer, options) });
  const onClose = vi.fn();
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/sors"]}>
        <Routes>
          <Route path="/sors" element={<SorCommission opportunityId="sor-1" onClose={onClose} />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText("Release Conditions");
  return { calls, container, onClose };
}
const pesos = (container) => [...new Set(pesosIn(container.textContent))].sort();
const level = () => screen.getByRole("group", { name: "Levels" }).querySelector("[aria-current=step]").textContent;
const stage = () => screen.getByTestId("zoom-stage");
const follows = () => screen.queryAllByRole("button", { name: /^Follow/ }).map((b) => b.getAttribute("aria-label"));

beforeEach(() => {
  vi.restoreAllMocks();
  width = WIDE;
  // Steps are taken at once, as for someone who asked for less motion.
  vi.stubGlobal("matchMedia", (query) => ({ matches: query.includes("reduced-motion"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("each viewer's Commission view", () => {
  it("starts a warehouse worker on themselves, with their amount, their department's total and nothing else", async () => {
    const { container } = await show("kiko");
    expect(screen.getByText("You would get ₱1,496.25.")).toBeInTheDocument();
    expect(pesos(container)).toEqual(["₱1,496.25", "₱9,975.00"]);
    expect(screen.getByText("You see your own amounts and your department's total.")).toBeInTheDocument();
    // Only their own piece can be followed, in the pool and in the department.
    expect(follows()).toEqual(["Follow You, Packer, ₱1,496.25", "Follow You, Packer, ₱1,496.25, 15%"]);
    expect(screen.queryByRole("button", { name: /positions on this SOR/i })).not.toBeInTheDocument();
  });

  it("gives a salesperson the same for Sales", async () => {
    const { container } = await show("olga");
    expect(screen.getByText("You would get ₱7,980.00.")).toBeInTheDocument();
    expect(pesos(container)).toEqual(["₱11,400.00", "₱7,980.00"]);
  });

  it("lets a head follow each person of their department", async () => {
    const { container } = await show("bruno", { settled: true, cuts: { lena: [{ key: "adjustment", percent: 10, amount: 149.63, reason: "Late" }] } });
    expect(screen.getByText("You are paid ₱4,987.50.")).toBeInTheDocument();
    expect(screen.getByText(/You head Operations, so you also see each person there/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("toolbar", { name: "People in Operations" })).getByRole("button", { name: /Lena Torres/ }));
    expect(screen.getByText("Lena Torres is paid ₱1,346.62.")).toBeInTheDocument();
    expect(screen.getByText("Packer. Adjustment 10%: less ₱149.63. Late.")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/₱1,100,000|₱28,500|₱11,400/);
  });

  it("starts a full viewer on the pool, with every amount and the positions to change", async () => {
    const { container } = await show("full");
    for (const amount of ["₱1,100,000.00", "₱28,500.00", "₱11,400.00", "₱7,125.00"]) expect(container.textContent).toContain(amount);
    expect(screen.queryByText(/You see your own amounts/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change positions on this SOR" }));
    expect(screen.getByRole("button", { name: "Change allocation for this SOR" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change Packer holders on this SOR" })).toBeInTheDocument();
  });

  it("gives someone with no share the dates, conditions and percentages, and no amount", async () => {
    width = NARROW;
    const { container } = await show("noShare", { missing: ["hr_clearance"] });
    expect(level()).toBe("Pool");
    expect(pesos(container)).toEqual([]);
    expect(screen.getByText("You have no share on this SOR, so you see its percentages and no amounts.")).toBeInTheDocument();
    expect(within(stage()).getByText("40%")).toBeInTheDocument();
    expect(within(stage()).queryAllByRole("button")).toEqual([]);
    expect(within(screen.getByRole("listitem", { name: "HR Clearance" })).getByText("Waiting")).toBeInTheDocument();
    // The Commission page has nothing for them.
    expect(screen.queryByRole("button", { name: /View in Commission/ })).not.toBeInTheDocument();
  });
});

describe("at the top", () => {
  it("says when it was won and paid, its cycle, its release and what is still missing", async () => {
    await show("olga", { missing: ["hr_clearance", "project_completion"] });
    expect(screen.getByText("PO date").parentElement).toHaveTextContent("May 4, 2027");
    expect(screen.getByText("Client paid").parentElement).toHaveTextContent("Aug 19, 2027");
    expect(screen.getByText("Commission Cycle").parentElement).toHaveTextContent("Apr to Sep 2027");
    expect(screen.getByText("Expected release").parentElement).toHaveTextContent("November 2027");
    expect(screen.getByText("Still missing:").parentElement).toHaveTextContent("HR Clearance, Project Completion");
  });

  it("says who can fill in a missing Contract Date", async () => {
    const none = { contractDate: null, schedule: { cycleStart: null, cycleEnd: null, release: null, onRelease: false, paidOutside: false, waiting: ["conditions"], lateFor: null }, missing: ["contract_date"] };
    await show("kiko", { ...none, contractDateBy: { dealOwner: "Olga Cruz", canFill: false } });
    expect(screen.getByText(/no Contract Date yet/)).toHaveTextContent("The Deal Team can type it in with Edit. Ask Olga Cruz.");
    expect(screen.queryByText("Commission Cycle")).not.toBeInTheDocument();
  });

  it("tells someone who can edit it to type it in", async () => {
    await show("olga", { contractDate: null, schedule: { release: null, waiting: [] }, missing: ["contract_date"], contractDateBy: { dealOwner: "Olga Cruz", canFill: true } });
    expect(screen.getByText(/no Contract Date yet/)).toHaveTextContent("Press Edit at the top and type the day of the client's PO.");
  });

  it("opens the Commission page on this SOR", async () => {
    const { onClose } = await show("olga");
    fireEvent.click(screen.getByRole("button", { name: /View in Commission/ }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByText("/sors/commission?record=sor-1")).toBeInTheDocument();
  });
});

describe("the Release Conditions", () => {
  it("keep their ticks for those who may give them, and refresh the view", async () => {
    const { calls } = await show("noShare", { missing: ["hr_clearance"], canTick: ["hr_clearance"] });
    fireEvent.click(screen.getByRole("button", { name: "Tick HR Clearance" }));
    await waitFor(() => expect(calls.filter((c) => c.name === "commission_sor_view")).toHaveLength(2));
    expect(calls.find((c) => c.name === "commission_tick_condition").args).toMatchObject({ p_opportunity_id: "sor-1", p_condition: "hr_clearance" });
    // One read serves the whole view.
    expect(calls.some((c) => c.name === "commission_sor_conditions")).toBe(false);
  });
});

describe("the wide zoom", () => {
  it("is one Tab stop per column, with arrow keys inside it and Enter to follow", async () => {
    await show("full");
    const people = screen.getByRole("toolbar", { name: "People in the pool" });
    const buttons = within(people).getAllByRole("button");
    expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toHaveLength(1);
    act(() => buttons[0].focus());
    fireEvent.keyDown(document.activeElement, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(document.activeElement, { key: "End" });
    expect(document.activeElement).toHaveAccessibleName("Follow No one yet, HR Lead, ₱7,125.00");
    fireEvent.keyDown(document.activeElement, { key: "Home" });
    fireEvent.keyDown(document.activeElement, { key: "ArrowUp" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(within(people).getByRole("button", { name: /Kiko Santos/ }), { key: "Enter" });
    expect(screen.getByText("Kiko Santos would get ₱1,496.25.")).toBeInTheDocument();
    expect(within(people).getByRole("button", { name: /Kiko Santos/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("toolbar", { name: "People in Operations" })).toBeInTheDocument();
  });

  it("can be read without the picture", async () => {
    await show("kiko");
    const words = screen.getByRole("heading", { name: "The commission in words" }).parentElement;
    expect(words).toHaveTextContent("The contract: Amount hidden. What the client pays.");
    expect(words).toHaveTextContent("Operations: ₱9,975.00. 35% of the pool.");
    expect(within(words).getByText("Lena Torres, Packer, 15%")).toBeInTheDocument();
    expect(within(words).getByText("You, Packer, ₱1,496.25, 15%")).toBeInTheDocument();
  });
});

describe("the narrow zoom", () => {
  beforeEach(() => (width = NARROW));

  it("goes in by a tap, keeps the keyboard on the level it opened, and comes out again", async () => {
    await show("full");
    expect(level()).toBe("Pool");
    fireEvent.click(within(stage()).getByRole("button", { name: /Zoom into Operations/ }));
    await waitFor(() => expect(within(stage()).getByRole("button", { name: /Zoom into Lena Torres/ })).toBeInTheDocument());
    expect(level()).toBe("Operations");
    expect(document.activeElement).toHaveTextContent("Operations");
    fireEvent.click(within(stage()).getByRole("button", { name: /Zoom into Lena Torres/ }));
    expect(level()).toBe("Lena");
    expect(screen.getByText("Lena Torres would get ₱1,496.25.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(level()).toBe("Operations");
  });

  it("jumps by its labels, and starts again after the last level", async () => {
    await show("kiko");
    expect(level()).toBe("You");
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(level()).toBe("Contract");
    expect(screen.getByRole("button", { name: "Zoom out" })).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(within(stage()).getByRole("button", { name: "Zoom into the pool, 3%" })).toBeInTheDocument());
    fireEvent.click(within(stage()).getByRole("button", { name: "Zoom into the pool, 3%" }));
    expect(level()).toBe("Pool");
    fireEvent.click(screen.getByRole("button", { name: "Operations" }));
    // Nobody else's piece can be pressed.
    await waitFor(() => expect(within(stage()).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Zoom into You, Packer, ₱1,496.25, 15%"]));
  });
});

describe("the dates of an SOR whose release closed first", () => {
  it("say which release it missed", async () => {
    const schedule = { onRelease: false, paidOutside: false, release: { kind: "may", year: 2028, status: null }, waiting: ["release_closed"], lateFor: { kind: "november", year: 2027 }, cycleStart: "2027-04-01", cycleEnd: "2027-09-30" };
    await show("full", { schedule });
    expect(screen.getByText(/The November 2027 release was already approved, so it joins the next one/)).toBeInTheDocument();
  });
});

describe("with nothing to draw", () => {
  it("says so when there is no Commission Rate, and still shows the rest", async () => {
    await show("olga", { split: null, mine: null });
    expect(screen.getByText(/There is no Commission Rate for this SOR's date yet/)).toBeInTheDocument();
    expect(screen.getByText("PO date")).toBeInTheDocument();
  });

  it("says why when the database refuses", async () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "x" } });
    stubRpc("commission_sor_view", () => {
      throw pgrstError("42501", "You can't see the commission on this SOR.");
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><SorCommission opportunityId="sor-1" /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("You can't see the commission on this SOR.")).toBeInTheDocument();
  });
});
