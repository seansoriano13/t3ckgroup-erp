/**
 * #618 (spec #609), redesigned: the Calendar's Gantt. People are grouped by
 * department, one bar per multi-day request. HR-style viewers can show pending
 * bars (styled apart from approved ones); everyone else gets approved entries
 * only. The mock behaves like the server: pending rows only come back when asked for.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CalendarPage from "@/pages/calendar/index";
import { renderWithProviders } from "@/test/support";
import { makeEmployee, makeHrEmployee } from "@/test/factories";
import { manilaToday } from "@/lib/manilaDate.js";

const mocks = vi.hoisted(() => ({ user: null, fetch: null }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mocks.user, isAuthLoading: false }),
}));
vi.mock("@/services/calendarService", () => ({
  calendarService: { fetchEntries: (args) => mocks.fetch(args) },
}));

const month = manilaToday().slice(0, 8);
const row = (kind, id, person, date, status = "APPROVED") => ({
  kind,
  id: `${id}-${date}`,
  group_id: id,
  starts_at: `${date}T01:00:00Z`,
  ends_at: `${date}T09:00:00Z`,
  all_day: false,
  manila_date: date,
  employee: { id: person.id, name: person.name, department: person.department, avatar: null },
  status,
  hours: 8,
  venue: null,
  title: kind,
  details: {},
});
const ana = { id: "p1", name: "Ana Cruz", department: "SALES" };
const ben = { id: "p2", name: "Ben Lim", department: "IT" };
const all = [
  row("SIL", "a", ana, `${month}10`),
  row("SIL", "a", ana, `${month}11`),
  row("OFFSET", "b", ben, `${month}12`, "PENDING"),
];

const PathProbe = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="path">{pathname + search}</output>;
};

const renderGantt = async () => {
  const user = userEvent.setup();
  renderWithProviders(
    <MemoryRouter initialEntries={[`/calendar?layout=gantt&weeks=2&date=${month}10`]}>
      <CalendarPage />
      <PathProbe />
    </MemoryRouter>,
  );
  await screen.findByTestId("calendar-gantt");
  return user;
};

beforeEach(() => {
  window.localStorage.clear();
  mocks.fetch = vi.fn(async ({ includePending }) =>
    includePending ? all : all.filter((e) => e.status === "APPROVED"),
  );
});

describe("Calendar Gantt", () => {
  it("shows SOR dates in their own group, one row per SOR, and a click opens the SOR", async () => {
    mocks.user = makeEmployee({ name: "Dana Reyes" });
    const sorDate = (id, date, label) => ({
      ...row("SOR_DATE", id, ana, date),
      group_id: "opp-1",
      employee: null,
      all_day: true,
      hours: null,
      title: `Acme Depot · ${label}`,
      details: { opportunity_id: "opp-1", field_label: label, client_name: "Acme", sales_reference: "S00123" },
    });
    mocks.fetch = vi.fn(async () => [sorDate("v1", `${month}10`, "Retention release date"), sorDate("v2", `${month}12`, "Warranty check")]);
    const user = await renderGantt();

    const sorRow = await screen.findByTestId("sor-row-opp-1");
    expect(within(sorRow).getByText("S00123")).toBeInTheDocument();
    expect(within(sorRow).getAllByRole("button")).toHaveLength(2);
    await user.click(within(sorRow).getByRole("button", { name: /Retention release date/ }));
    expect(screen.getByTestId("path")).toHaveTextContent("/sors?open=sor:opp-1");
  });

  it("shows an HR viewer pending bars once asked, styled apart from approved ones", async () => {
    mocks.user = makeHrEmployee();
    const user = await renderGantt();
    expect(await screen.findAllByTestId("people-bar")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(screen.getByLabelText("Show pending"));
    await screen.findByTestId("person-p2");

    const bars = await screen.findAllByTestId("people-bar");
    expect(bars).toHaveLength(2);
    const pending = bars.find((b) => b.dataset.pending === "true");
    const approved = bars.find((b) => b.dataset.pending === "false");
    expect(pending).toHaveTextContent("Offset · pending");
    expect(pending.className).toContain("border-dashed");
    expect(approved.className).not.toContain("border-dashed");
  });

  it("shows an ordinary employee approved entries only, one bar per multi-day group", async () => {
    mocks.user = makeEmployee({ name: "Dana Reyes" });
    await renderGantt();

    const bars = await screen.findAllByTestId("people-bar");
    expect(bars).toHaveLength(1);
    expect(bars[0]).toHaveTextContent("SIL · 2 days");
    expect(screen.getByTestId(`out-${month}10`)).toHaveTextContent("1 out");
    expect(screen.queryByText("Ben Lim")).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledWith(expect.objectContaining({ includePending: false }));
  });

  it("limits the rows to the people chosen in the filter", async () => {
    mocks.user = makeEmployee({ name: "Dana Reyes" });
    mocks.fetch = vi.fn(async () => [...all.filter((e) => e.employee.id === "p1"), row("SIL", "b", ben, `${month}12`)]);
    const user = await renderGantt();
    expect(await screen.findByTestId("person-p2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(screen.getByRole("checkbox", { name: "Ben Lim" }));
    expect(screen.queryByTestId("person-p1")).toBeNull();
    expect(screen.getByTestId("person-p2")).toBeInTheDocument();
  });

  it("groups people by department and narrows the rows by name or department", async () => {
    mocks.user = makeHrEmployee();
    const user = await renderGantt();
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(screen.getByLabelText("Show pending"));
    await screen.findByTestId("person-p2");
    expect(screen.getByRole("button", { name: /^IT/ })).toHaveAttribute("aria-expanded", "true");

    await user.type(screen.getByLabelText("Find a person or department"), "it");
    expect(screen.queryByTestId("person-p1")).toBeNull();
    expect(within(screen.getByTestId("person-p2")).getByText("Ben Lim")).toBeInTheDocument();
  });
});
