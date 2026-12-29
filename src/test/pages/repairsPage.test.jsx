import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";

import { renderWithProviders, setupUser, chooseOption } from "@/test/support";
import { stubRpc } from "@/test/msw/server";
import RepairsPage from "@/pages/repairs";
import RepairsSorSection from "@/components/sor/RepairsSorSection";

/** The Repair list (#2011): the page and the SOR's "1 item in repair". The database's rules are in the policy tier. */

let authUser;
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }));

const row = (over = {}) => ({
  id: "r-1",
  transmittal_id: "t-1",
  transmittal_number: "TG03-901",
  product: "Winch",
  quantity: 1,
  unit: "Unit",
  fault: "Warehouse: Cracked housing",
  state: "open",
  since: "2027-01-10T01:00:00Z",
  holder_id: null,
  ...over,
});
const rows = [
  row({ id: "r-old", product: "Pump", since: "2027-01-02T01:00:00Z" }),
  row({ id: "r-new", rated_good_at: "2027-01-12T01:00:00Z" }),
  row({ id: "r-done", product: "Radio", state: "returned", closing_note: "Sent back", closed_at: "2027-01-05T01:00:00Z" }),
];

function open(path = "/repairs", accessRights = { purchasing: "full" }) {
  authUser = { id: "me", accessRights };
  renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<p>Home</p>} />
        <Route path="/repairs" element={<RepairsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return setupUser();
}

const names = () => screen.getAllByRole("row").slice(1).map((r) => r.textContent);

beforeEach(() => {
  stubRpc("repair_list", rows);
  stubRpc("repair_people", [{ id: "p-1", name: "Ana Cruz" }]);
});

describe("the Repairs page", () => {
  it("lists open items with the longest wait on top, and closed ones in their own tab", async () => {
    const user = open();
    await screen.findByText("Pump");
    expect(names()[0]).toContain("Pump");
    expect(names()[1]).toContain("Winch");
    expect(screen.queryByText("Radio")).toBeNull();

    await user.click(screen.getByRole("tab", { name: /Closed/ }));
    expect(screen.getByText("Radio")).toBeTruthy();
    expect(screen.queryByText("Pump")).toBeNull();
  });

  it("searches", async () => {
    const user = open();
    await screen.findByText("Pump");
    await user.type(screen.getByPlaceholderText("Search repairs"), "winch");
    await waitFor(() => expect(screen.queryByText("Pump")).toBeNull());
  });

  it("opens one item from its link, offers to close one now rated good, and needs an outcome and a line", async () => {
    const calls = [];
    stubRpc("repair_close", (args) => {
      calls.push(args);
      return null;
    });
    const user = open("/repairs?item=r-new");

    await screen.findByText("Now rated good. Close it if the work is done.");
    await user.click(screen.getByRole("button", { name: "Close it" }));
    const dialog = await screen.findByRole("dialog", { name: "Close item" });
    const submit = within(dialog).getByRole("button", { name: "Close item" });
    expect(submit.disabled).toBe(true);
    await chooseOption(user, within(dialog).getByRole("combobox"), "Fixed");
    expect(submit.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText("What was done"), "New seal");
    await user.click(submit);
    await waitFor(() => expect(calls).toEqual([{ p_id: "r-new", p_state: "fixed", p_note: "New seal" }]));
  });

  it("saves the next step", async () => {
    const calls = [];
    stubRpc("repair_set_next", (args) => {
      calls.push(args);
      return null;
    });
    const user = open("/repairs?item=r-old");
    await user.type(await screen.findByLabelText("Next step"), "Call the supplier");
    await user.click(screen.getByRole("button", { name: "Save next step" }));
    await waitFor(() => expect(calls).toEqual([{ p_id: "r-old", p_holder_id: null, p_next_step: "Call the supplier", p_next_date: null }]));
  });

  it("gives Finance the list and the item with no way to change them", async () => {
    open("/repairs?item=r-old", { finance: "full" });
    await screen.findByText("Who has it");
    expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close item" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add photo" })).toBeNull();
  });

  it("sends anyone else home", async () => {
    open("/repairs", { sales: "full" });
    expect(await screen.findByText("Home")).toBeTruthy();
  });
});

describe("the SOR's items in repair", () => {
  it.each([
    [1, "1 item in repair"],
    [2, "2 items in repair"],
  ])("says how many: %i", async (count, words) => {
    authUser = { id: "me", accessRights: { sales: "full" } };
    stubRpc("repairs_for_sor", rows.slice(0, count));
    renderWithProviders(
      <MemoryRouter>
        <RepairsSorSection opportunityId="o-1" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(words)).toBeTruthy();
    // No Repair list access: nothing to open.
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  });
});
