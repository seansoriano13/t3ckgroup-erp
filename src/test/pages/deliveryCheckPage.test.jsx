import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";

import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc } from "@/test/msw/server";
import DeliveryCheckPage from "@/pages/deliveries/[opportunityId]";

/** "Check before leaving" at phone width (#2012). The database's rules are in the policy tier. */

vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" } }) }));

const line = (over) => ({
  kind: "product", parent_line_id: null, parent_label: null, unit: "Unit", sent_before: 0, counted: null,
  ticked: false, missing: false, note: null, changed_at: null, photos: [], ...over,
});
const data = () => ({
  can_write: true,
  ready: true,
  sor: { id: "o-1", code: "SOR-9", reference: "S100", title: "Rope kit" },
  repairs: [{ product: "winch", fault: "Cable cut" }],
  checks: [
    {
      id: "c-1", trip: 1, state: "open", events: [],
      lines: [
        line({ id: "l-truck", description: "Rescue Truck", promised: 1, going: 1 }),
        line({ id: "l-beacon", kind: "inclusion", parent_label: "Rescue Truck", description: "Beacon light", promised: 2, going: 2, unit: "pcs" }),
        line({ id: "l-winch", description: "Winch", promised: 5, going: 5 }),
      ],
    },
  ],
});

let sent;
let saves;
let online;

beforeEach(() => {
  window.innerWidth = 390;
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  sent = [];
  saves = [];
  stubRpc("delivery_check_get", data());
  stubRpc("delivery_check_put_line", (args) => {
    sent.push(args);
    return "saved";
  });
  stubRpc("delivery_check_save", (args) => {
    saves.push(args);
    return null;
  });
});
afterEach(() => vi.restoreAllMocks());

function open() {
  renderWithProviders(
    <MemoryRouter initialEntries={["/deliveries/o-1"]}>
      <Routes>
        <Route path="/deliveries/:opportunityId" element={<DeliveryCheckPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return setupUser();
}
const signal = (on) =>
  act(async () => {
    online = on;
    window.dispatchEvent(new Event(on ? "online" : "offline"));
  });

describe("Check before leaving", () => {
  it("lists each thing with what comes with it, and warns on an item in repair", async () => {
    open();
    expect(await screen.findByText("Comes with Rescue Truck")).toBeTruthy();
    expect(screen.getByText("In repair: Cable cut")).toBeTruthy();
    expect(screen.getByText("0 of 3 ticked")).toBeTruthy();
  });

  it("ticks with the count and sends it", async () => {
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Tick Winch" }));
    expect(screen.getByLabelText("Count of Winch").value).toBe("5");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ p_line_id: "l-winch", p_ticked: true, p_counted: 5, p_going: 5 });
    expect(await screen.findByText("Sent")).toBeTruthy();
  });

  it("keeps ticks with no signal, across a reopened page, and sends them when it is back", async () => {
    const user = open();
    await screen.findByRole("button", { name: "Tick Winch" });
    await signal(false);
    await user.click(screen.getByRole("button", { name: "Tick Winch" }));
    await user.click(screen.getByRole("button", { name: "All set" }));
    await user.click(await screen.findByRole("button", { name: "Save as All set" }));
    expect(screen.getByText("Saved on this phone, waiting for signal")).toBeTruthy();
    expect(screen.getByText(/Kept as All set/)).toBeTruthy();
    expect(sent).toHaveLength(0);

    // The browser is closed and opened again: the queue is still there.
    document.body.innerHTML = "";
    online = true;
    open();
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(sent).toMatchObject([{ p_line_id: "l-winch", p_ticked: true }]);
    expect(saves[0]).toMatchObject({ p_check_id: "c-1", p_outcome: "all_set" });
  });

  it("lists only what goes today once a line is taken off", async () => {
    const user = open();
    const truck = (await screen.findByText("Rescue Truck")).closest("li");
    await user.click(within(truck).getByRole("button", { name: /Change quantity/ }));
    await user.click(within(truck).getByRole("button", { name: "Not going today" }));
    expect(screen.getByRole("button", { name: "Put back" })).toBeTruthy();
    expect(screen.getByText("0 of 2 ticked")).toBeTruthy();
  });

  it("asks which lines are missing", async () => {
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Tick Winch" }));
    await user.click(screen.getByRole("button", { name: "Something is missing" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save as missing" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({ p_outcome: "missing", p_missing_line_ids: ["l-truck", "l-beacon"] });
  });
});
