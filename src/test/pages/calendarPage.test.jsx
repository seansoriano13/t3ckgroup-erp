/**
 * #615 (spec #609), redesigned: the Calendar page. Entries come from the server
 * projection (mocked here), are drawn from the kind registry, and honour the
 * layer toggles. Multi-day Time Off is one bar in the month; the day page lists
 * who is out. The detail panel shows a reason only when the data carries one,
 * and a multi-day request's whole range.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigationType } from "react-router";
import { stubRoomyScreen } from "@/test/roomyScreen";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CalendarPage from "@/pages/calendar/index";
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

// The Monday of the 8th to the 14th, so the next day is always in the same week row, whatever month the tests run in.
const month = manilaToday().slice(0, 8);
const monday = [8, 9, 10, 11, 12, 13, 14].find((n) => new Date(`${month}${String(n).padStart(2, "0")}T00:00:00Z`).getUTCDay() === 1);
const day = month + String(monday).padStart(2, "0");
const nextDay = month + String(monday + 1).padStart(2, "0");
const entry = (kind, id, name, details = {}, manila_date = day) => ({
  kind,
  id,
  group_id: id,
  starts_at: `${day}T01:00:00Z`,
  ends_at: `${day}T09:00:00Z`,
  all_day: false,
  manila_date,
  employee: { id: `emp-${id}`, name, department: "SALES", avatar: null },
  status: "APPROVED",
  hours: 8,
  venue: null,
  title: kind,
  details,
});

// Open the selected day's page from the toolbar's day button.
const openDayPanel = async (user) => {
  await user.click(await screen.findByRole("button", { name: /^[A-Z][a-z]{2} · [A-Z][a-z]{2} \d+/ }));
  return screen.findByTestId("calendar-day");
};

const renderPage = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={[`/calendar?date=${day}`]}>
      <CalendarPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  stubRoomyScreen();
  window.localStorage.clear();
  mocks.user = makeEmployee({ name: "Dana Reyes" });
  mocks.entries = [
    entry("SIL", "a", "Ana Cruz"),
    entry("OFFSET", "b", "Ben Lim", { reason: "Dental" }),
    entry("OVERTIME", "c", "Cara Tan"),
    entry("UNDERTIME", "d", "Dino Uy", {}, nextDay),
  ];
});

describe("Calendar page", () => {
  const sorDateEntry = () => ({
    ...entry("SOR_DATE", "sor-1", "x", {
      opportunity_id: "11111111-1111-4111-8111-111111111111",
      field_label: "Date of Delivery",
      sales_reference: "S00123",
    }),
    employee: null,
    all_day: true,
    hours: null,
    title: "Acme Rescue Depot · Date of Delivery",
  });
  const PathProbe = () => {
    const { pathname, search } = useLocation();
    return <output data-testid="path">{pathname + search}</output>;
  };

  it("lists an SOR date on the day page", async () => {
    const user = userEvent.setup();
    mocks.entries = [sorDateEntry()];
    renderPage();
    const rail = await openDayPanel(user);
    const section = await within(rail).findByRole("region", { name: "SOR dates" });
    const button = within(section).getByRole("button", { name: /Acme Rescue Depot/ });
    expect(within(button).getByText("Acme Rescue Depot")).toBeInTheDocument();
    expect(within(button).getByText("Date of Delivery · S00123")).toBeInTheDocument();
  });

  it("shows no SOR dates section on a day without one", async () => {
    const user = userEvent.setup();
    renderPage();
    const rail = await openDayPanel(user);
    await within(rail).findByRole("region", { name: "Out of office" });
    expect(within(rail).queryByRole("region", { name: "SOR dates" })).toBeNull();
  });

  it("puts no clock time in front of an all-day SOR date in the month", async () => {
    mocks.entries = [sorDateEntry()];
    renderPage();
    const cell = await screen.findByTestId(`day-${day}`);
    const line = (await within(cell.parentElement).findByText("Acme Rescue Depot · Date of Delivery")).closest("button");
    expect(line).not.toHaveTextContent("12a");
    expect(line.title).toBe("Acme Rescue Depot · Date of Delivery · All day");
  });

  it("shows an SOR date, all day, named after the SOR and the date, and clicking it opens the SOR", async () => {
    mocks.entries = [sorDateEntry()];
    const user = userEvent.setup();
    renderWithProviders(
      <MemoryRouter initialEntries={[`/calendar?date=${day}`]}>
        <CalendarPage />
        <PathProbe />
      </MemoryRouter>,
    );
    const cell = await screen.findByTestId(`day-${day}`);
    await user.click(await within(cell.parentElement).findByText("Acme Rescue Depot · Date of Delivery"));
    expect(screen.getByTestId("path")).toHaveTextContent("/sors?open=sor:11111111-1111-4111-8111-111111111111");
  });

  it("an entry link to an SOR date still shows its detail, with a link to the SOR", async () => {
    mocks.entries = [sorDateEntry()];
    renderWithProviders(
      <MemoryRouter initialEntries={[`/calendar?date=${day}&entry=sor_date:sor-1`]}>
        <CalendarPage />
      </MemoryRouter>,
    );
    const link = await screen.findByRole("link", { name: /open sor/i });
    expect(link).toHaveAttribute("href", "/sors?open=sor:11111111-1111-4111-8111-111111111111");
  });

  it("shows approved SIL, Offset, Overtime and Undertime entries", async () => {
    renderPage();
    const cell = await screen.findByTestId(`day-${day}`);
    const week = cell.parentElement;
    expect(await within(week).findByText(/Ana C\. · SIL/)).toBeInTheDocument();
    expect(within(week).getByText(/Ben L\. · Offset/)).toBeInTheDocument();
    expect(within(week).getByText("Cara T. overtime")).toBeInTheDocument();
    expect(within(week).getByText("Dino U. undertime")).toBeInTheDocument();
  });

  it("lists the selected day above the hours: who is out, and overtime", async () => {
    const user = userEvent.setup();
    renderPage();
    const rail = await openDayPanel(user);
    const out = await within(rail).findByRole("region", { name: "Out of office" });
    expect(within(out).getByText("Ana Cruz")).toBeInTheDocument();
    expect(within(out).getByText("Ben Lim")).toBeInTheDocument();
    expect(within(out).queryByText("Dino Uy")).toBeNull();
    expect(within(within(rail).getByRole("region", { name: "Overtime" })).getByText("Cara Tan")).toBeInTheDocument();
  });

  it("opens the day that is clicked, and Back returns to the month", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId(`day-${nextDay}`));
    const out = within(await screen.findByTestId("calendar-day")).getByRole("region", { name: "Out of office" });
    expect(within(out).getByText("Dino Uy")).toBeInTheDocument();
    expect(within(out).queryByText("Ana Cruz")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Back to / }));
    expect(await screen.findByTestId("calendar-month")).toBeInTheDocument();
  });

  it("keeps the filters when a day opens and when going back", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Cara T. overtime");
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(screen.getByRole("checkbox", { name: "Ana Cruz" }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByTestId(`day-${day}`));
    const page = await screen.findByTestId("calendar-day");
    expect(within(page).getByText("Ana Cruz")).toBeInTheDocument();
    expect(within(page).queryByText("Ben Lim")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Back to / }));
    await screen.findByTestId("calendar-month");
    expect(screen.getByRole("button", { name: "Remove filter Ana Cruz" })).toBeInTheDocument();
    expect(screen.queryByText("Cara T. overtime")).toBeNull();
  });

  it("opens the day with Enter after arrowing to it", async () => {
    const user = userEvent.setup();
    renderPage();
    const cell = await screen.findByTestId(`day-${day}`);
    cell.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.queryByTestId("calendar-day")).toBeNull();
    await user.keyboard("{Enter}");
    expect(within(await screen.findByTestId("calendar-day")).getByText("Dino Uy")).toBeInTheDocument();
  });

  it("hides a layer's entries when it is turned off, and remembers the choice", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Cara T. overtime");

    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(screen.getByRole("button", { name: /^Overtime/ }));

    expect(screen.queryByText("Cara T. overtime")).toBeNull();
    expect(screen.queryByRole("region", { name: "Overtime" })).toBeNull();
    expect(screen.getByText(/Ana C\. · SIL/)).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("calendar.layers")).overtime).toBe(false);
  });

  it("shows an approved LWOP in the month view and hides it when Time Off is off", async () => {
    const user = userEvent.setup();
    mocks.entries = [entry("LWOP", "l", "Lia Gomez")];
    renderPage();
    const cell = await screen.findByTestId(`day-${day}`);
    expect(await within(cell.parentElement).findByText(/Lia G\. · LWOP/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(screen.getByRole("button", { name: /^Time Off/ }));
    expect(screen.queryByText(/Lia G\. · LWOP/)).toBeNull();
  });

  it("still works when browser storage throws", async () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    renderPage();
    expect(await screen.findByText(/Ana C\. · SIL/)).toBeInTheDocument();
    spy.mockRestore();
  });

  it("shows the reason in the detail panel only when the data has one", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText(/Ben L\. · Offset/));
    expect(await screen.findByText("Dental")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByText(/Ana C\. · SIL/));
    expect(await screen.findAllByText("Ana Cruz")).not.toHaveLength(0);
    expect(screen.queryByText("Reason")).toBeNull();
  });

  it("closing an entry opened from the page steps Back; one opened by a link just clears the address", async () => {
    const Probe = () => {
      const { search } = useLocation();
      return <output data-testid="probe">{`${useNavigationType()}${search.includes("entry=") ? " open" : " closed"}`}</output>;
    };
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(
      <MemoryRouter initialEntries={[`/calendar?date=${day}`]}>
        <CalendarPage />
        <Probe />
      </MemoryRouter>,
    );
    await user.click(await screen.findByText(/Ben L\. · Offset/));
    expect(await screen.findByText("Dental")).toBeInTheDocument();
    expect(screen.getByTestId("probe")).toHaveTextContent("PUSH open");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("probe")).toHaveTextContent("POP closed");
    unmount();

    renderWithProviders(
      <MemoryRouter initialEntries={[`/calendar?date=${day}&entry=offset:b`]}>
        <CalendarPage />
        <Probe />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Dental")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("probe")).toHaveTextContent("REPLACE closed");
  });

  it("draws a multi-day request as one bar and opens its whole range", async () => {
    const user = userEvent.setup();
    const days = ["07", "08", "09"].map((d) => manilaToday().slice(0, 8) + d);
    mocks.entries = days.map((d) => ({ ...entry("SIL", `g-${d}`, "Ana Cruz", {}, d), group_id: "g" }));
    renderPage();

    const bars = await screen.findAllByText(/Ana Cruz · SIL|Ana C\. · SIL/);
    // One bar per week the request touches (the 7th to the 9th may cross a Monday).
    expect(bars.length).toBeLessThanOrEqual(2);
    await user.click(bars[0]);
    expect(await screen.findByText("Dates")).toBeInTheDocument();
    expect(screen.getByText("Total hours").parentElement).toHaveTextContent("24");
    expect(screen.getByText("Days").parentElement).toHaveTextContent("3");
  });

  it("offers the pending switch to HR viewers only", async () => {
    renderPage();
    await screen.findByText(/Ana C\. · SIL/);
    expect(screen.queryByLabelText("Show pending")).toBeNull();
  });

  describe("filters", () => {
    const withActivity = () => {
      mocks.entries = [
        entry("SIL", "a", "Ana Cruz"),
        entry("OVERTIME", "c", "Cara Tan"),
        {
          ...entry("MEETING", "m", "Dana Reyes", {
            activity_type: "MEETING",
            facilitator: { id: "emp-lead", name: "Lee Lead", department: "IT" },
            participants: [{ id: "emp-part", name: "Pat Part", department: "IT" }],
          }),
          employee: { id: mocks.user.id, name: "Dana Reyes", department: "SALES" },
          title: "Weekly sync",
        },
      ];
    };

    it("puts every filter behind one Filters button with a count", async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText(/Ana C\. · SIL/);
      expect(screen.getAllByRole("button", { name: /^Filters/ })).toHaveLength(1);
      expect(screen.queryByRole("button", { name: /^Overtime/ })).toBeNull();

      await user.click(screen.getByRole("button", { name: /^Filters/ }));
      for (const name of [/^Activities/, /^Time Off/, /^Overtime/, /^Event/]) {
        expect(screen.getByRole("button", { name })).toBeInTheDocument();
      }
      await user.click(screen.getByRole("button", { name: /^Overtime/ }));
      expect(screen.getByRole("button", { name: /^Filters.*1/ })).toBeInTheDocument();
    });

    it("shows a chip for a filter that is on, and removing the chip turns it off", async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText("Cara T. overtime");
      await user.click(screen.getByRole("button", { name: /^Filters/ }));
      await user.click(screen.getByRole("button", { name: /^Overtime/ }));
      expect(screen.queryByText("Cara T. overtime")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Remove filter Overtime hidden" }));
      expect(await screen.findByText("Cara T. overtime")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Remove filter/ })).toBeNull();
    });

    it("Only me shows only the viewer's own entries", async () => {
      const user = userEvent.setup();
      mocks.entries = [entry("SIL", "a", "Ana Cruz"), { ...entry("OVERTIME", "c", "Dana Reyes"), employee: { id: mocks.user.id, name: "Dana Reyes", department: "SALES" } }];
      renderPage();
      await screen.findByText(/Ana C\. · SIL/);
      await user.click(screen.getByRole("button", { name: /^Filters/ }));
      await user.click(screen.getByRole("checkbox", { name: "Only me" }));

      expect(screen.queryByText(/Ana C\. · SIL/)).toBeNull();
      expect(screen.getByText("Dana R. overtime")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Remove filter Only me" }));
      expect(await screen.findByText(/Ana C\. · SIL/)).toBeInTheDocument();
    });

    it("picking a department shows only that department's people", async () => {
      const user = userEvent.setup();
      mocks.entries = [entry("SIL", "a", "Ana Cruz"), { ...entry("OFFSET", "b", "Ben Lim"), employee: { id: "emp-b", name: "Ben Lim", department: "IT" } }];
      renderPage();
      await screen.findByText(/Ana C\. · SIL/);
      await user.click(screen.getByRole("button", { name: /^Filters/ }));
      await user.click(screen.getByRole("checkbox", { name: "IT department" }));

      expect(screen.queryByText(/Ana C\. · SIL/)).toBeNull();
      expect(screen.getByText(/Ben L\. · Offset/)).toBeInTheDocument();
    });

    it("an Activity shows for a chosen Lead or Participant", async () => {
      const user = userEvent.setup();
      withActivity();
      renderPage();
      await screen.findByText(/Ana C\. · SIL/);
      await user.click(screen.getByRole("button", { name: /^Filters/ }));
      await user.click(screen.getByRole("checkbox", { name: "Pat Part" }));

      expect(screen.queryByText(/Ana C\. · SIL/)).toBeNull();
      expect(screen.getAllByText(/Weekly sync/).length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Remove filter Pat Part" })).toBeInTheDocument();
    });
  });
});
