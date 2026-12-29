/**
 * #1840 (spec #1838): Group Task Due Dates on the Calendar page. The server projection is mocked here;
 * who receives what is the policy test's job (1840-due-dates-on-calendar).
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { stubRoomyScreen } from "@/test/roomyScreen";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CalendarPage from "@/pages/calendar/index";
import Calendar from "@/components/calendar/Calendar";
import { TIME_OFF_OVERTIME_LAYERS } from "@/components/calendar/entryKinds.jsx";
import { OPEN_ENTITY_EVENT } from "@/utils/recordLink";
import { renderWithProviders } from "@/test/support";
import { makeEmployee } from "@/test/factories";
import { manilaToday } from "@/lib/manilaDate.js";

const mocks = vi.hoisted(() => ({ user: null, entries: [] }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mocks.user, isAuthLoading: false }),
}));
vi.mock("@/services/calendarService", () => ({
  calendarService: { fetchEntries: vi.fn(async () => mocks.entries) },
}));

const today = manilaToday();
// Today, so nothing seeded here is overdue unless a test says so.
const day = today;
const ana = { id: "emp-ana", name: "Ana Cruz", department: "SALES" };
const ben = { id: "emp-ben", name: "Ben Lim", department: "TECHNICAL" };

const due = (id, title, { date = day, status = "ACTIVE", mine = true, members = [ana] } = {}) => ({
  kind: "GROUP_TASK_DUE",
  id,
  group_id: id,
  starts_at: `${date}T15:59:00+00:00`,
  ends_at: `${date}T15:59:00+00:00`,
  all_day: true,
  manila_date: date,
  employee: null,
  status: "APPROVED",
  hours: null,
  venue: null,
  title,
  details: { task_status: status, mine, members },
});

const renderPage = (search = `?date=${day}`) =>
  renderWithProviders(
    <MemoryRouter initialEntries={[`/calendar${search}`]}>
      <CalendarPage />
    </MemoryRouter>,
  );

const cell = async (date = day) => (await screen.findByTestId(`day-${date}`)).parentElement;
const openFilters = async (user) => {
  await user.click(await screen.findByRole("button", { name: /Filters/ }));
};
const restSwitch = () => screen.queryByRole("switch", { name: "Show Group Tasks I am not on" });

beforeEach(() => {
  stubRoomyScreen();
  window.localStorage.clear();
  mocks.user = makeEmployee({ name: "Dana Reyes" });
  mocks.entries = [due("t1", "Trade show stand")];
});

describe("Due Dates on the Calendar", () => {
  it("shows a Due Date on its day, saying what it is", async () => {
    renderPage();
    expect(await within(await cell()).findByText("Due: Trade show stand")).toBeInTheDocument();
  });

  it("says in words that a task is overdue, only while it is not finished", async () => {
    const past = `${Number(today.slice(0, 4)) - 1}-03-10`;
    mocks.entries = [due("late", "Late report", { date: past }), due("done", "Closed report", { date: past, status: "HR_VERIFIED" })];
    renderPage(`?date=${past}`);
    const day = within(await cell(past));
    expect(await day.findByText("Overdue: Late report")).toBeInTheDocument();
    expect(day.getByText("Due: Closed report")).toBeInTheDocument();
    expect(day.getByText("Due: Closed report").closest("button")).toHaveAttribute("data-finished", "true");
  });

  it("shows both the Due Date and the Activity added with Add to Calendar", async () => {
    mocks.entries = [
      due("t1", "Trade show stand"),
      {
        ...due("m1", "Trade show stand"),
        kind: "MEETING",
        all_day: false,
        employee: { ...ana, avatar: null },
        details: { activity_type: "GROUP_TASK", group_task_id: "t1", stage: "APPROVED", facilitator: ana, participants: [ana] },
      },
    ];
    renderPage();
    const d = within(await cell());
    expect(await d.findByText("Due: Trade show stand")).toBeInTheDocument();
    expect(d.getByText("Trade show stand")).toBeInTheDocument();
  });

  it("can be turned off with the Due Dates layer", async () => {
    const user = userEvent.setup();
    renderPage();
    await within(await cell()).findByText("Due: Trade show stand");
    await openFilters(user);
    const toggle = screen.getByRole("button", { name: "Due Dates" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    expect(screen.queryByText("Due: Trade show stand")).toBeNull();
  });

  it("leaves tasks the viewer is not on behind a switch that starts off and stays once on", async () => {
    const user = userEvent.setup();
    mocks.entries = [due("t1", "Trade show stand"), due("t2", "Someone else's job", { mine: false })];
    renderPage();
    await within(await cell()).findByText("Due: Trade show stand");
    expect(screen.queryByText("Due: Someone else's job")).toBeNull();
    await openFilters(user);
    expect(restSwitch()).not.toBeChecked();
    await user.click(restSwitch());
    expect(await screen.findByText("Due: Someone else's job")).toBeInTheDocument();
    expect(restSwitch()).toBeChecked();
  });

  it("offers no switch to someone it would change nothing for", async () => {
    const user = userEvent.setup();
    renderPage();
    await within(await cell()).findByText("Due: Trade show stand");
    await openFilters(user);
    expect(restSwitch()).toBeNull();
  });

  it("filters by the task's members, people and departments alike", async () => {
    const user = userEvent.setup();
    mocks.entries = [due("t1", "Sales job", { members: [ana] }), due("t2", "Tech job", { members: [ben] })];
    renderPage();
    await within(await cell()).findByText("Due: Sales job");
    await openFilters(user);
    await user.click(screen.getByRole("checkbox", { name: "Ben Lim" }));
    expect(screen.queryByText("Due: Sales job")).toBeNull();
    expect(screen.getByText("Due: Tech job")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Ben Lim" }));
    await user.click(screen.getByRole("checkbox", { name: "SALES department" }));
    expect(screen.getByText("Due: Sales job")).toBeInTheDocument();
    expect(screen.queryByText("Due: Tech job")).toBeNull();
  });

  it("opens the title, status and members, with a link to the Group Task", async () => {
    const user = userEvent.setup();
    const opened = vi.fn();
    window.addEventListener(OPEN_ENTITY_EVENT, opened);
    mocks.entries = [due("t1", "Trade show stand", { status: "AWAITING_EVALUATION", members: [ana, ben] })];
    renderPage();
    await user.click(await within(await cell()).findByText("Due: Trade show stand"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText("Trade show stand").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("Awaiting Evaluation")).toBeInTheDocument();
    expect(within(dialog).getByText("Ana Cruz")).toBeInTheDocument();
    expect(within(dialog).getByText("Ben Lim")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Open Group Task" }));
    expect(opened.mock.calls[0][0].detail).toEqual({ id: "t1", type: "GROUP_TASK" });
    window.removeEventListener(OPEN_ENTITY_EVENT, opened);
  });

  it("lists it on the day page", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^[A-Z][a-z]{2} · [A-Z][a-z]{2} \d+/ }));
    const rail = await screen.findByTestId("calendar-day");
    const section = await within(rail).findByRole("region", { name: "Due Dates" });
    expect(within(section).getByText("Trade show stand")).toBeInTheDocument();
  });

  it("gives it a row on the Gantt", async () => {
    renderPage(`?date=${day}&layout=gantt`);
    const row = await screen.findByTestId("due-row-t1");
    expect(within(row).getByText("Trade show stand")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /^Due: Trade show stand/ })).toBeInTheDocument();
  });

  it("leaves no trace on the Time Off & Overtime view: no entry, toggle, switch or colour key", async () => {
    const user = userEvent.setup();
    mocks.entries = [due("t1", "Trade show stand"), due("t2", "Someone else's job", { mine: false })];
    renderWithProviders(
      <MemoryRouter initialEntries={[`/x?date=${day}`]}>
        <Calendar presetLayers={TIME_OFF_OVERTIME_LAYERS} />
      </MemoryRouter>,
    );
    await screen.findByTestId(`day-${day}`);
    expect(screen.queryByText(/Trade show stand/)).toBeNull();
    expect(within(screen.getByLabelText("Colour key")).queryByText("Due Date")).toBeNull();
    expect(within(screen.getByLabelText("Colour key")).getByText("SOR date")).toBeInTheDocument();
    await openFilters(user);
    expect(screen.queryByRole("button", { name: "Due Dates" })).toBeNull();
    expect(screen.getByRole("button", { name: "SOR dates" })).toBeInTheDocument();
    expect(restSwitch()).toBeNull();
  });
});

describe("Due Dates on a phone", () => {
  it("lists it under the selected day", async () => {
    window.matchMedia = (query) => {
      const max = /max-width: (\d+(?:\.\d+)?)px/.exec(query);
      const min = /min-width: (\d+)px/.exec(query);
      const matches = (!min || 375 >= Number(min[1])) && (!max || 375 <= Number(max[1])) && !query.includes("height");
      return { matches, media: query, addEventListener: () => {}, removeEventListener: () => {} };
    };
    renderPage();
    const list = await screen.findByTestId("agenda-day");
    expect(await within(list).findByText("Due: Trade show stand")).toBeInTheDocument();
  });
});
