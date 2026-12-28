import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi, beforeEach } from "vitest";

import SettingsPage from "@/pages/settings/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee, makeHrEmployee, makeSuperAdmin } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubAccessRpc } from "@/test/stubs/accessRpc";
import { stubIpasRpcs } from "@/test/stubs/ipasRpc";

/**
 * Settings > Access (#1836, spec #1830): who can open and do what. The database decides who may read
 * and change (policy 1831 and 1836); this is what the screen offers each person.
 */
const mockUser = vi.hoisted(() => ({ current: null }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, logout: vi.fn() }),
}));

const OWN = "You cannot change your own Purchasing, Finance or Logistics access.";
const ONLY_SA = "Only a Super Admin gives or takes Super Admin, leave management or Flow editor access.";

function LocationProbe() {
  return <div data-testid="loc">{useLocation().search}</div>;
}

const renderSettings = (search = "?tab=access") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[`/settings${search}`]}>
      <SettingsPage />
      <LocationProbe />
    </MemoryRouter>,
  );

const card = (testId) => screen.findByTestId(testId);
const groupsOf = (employeeId) =>
  db.rows("access_group_members").filter((m) => m.employee_id === employeeId).map((m) => m.group_id);

/** The starting groups, `person` already in the ones named. */
function seedAccess(person, keys = [], options = {}) {
  const access = stubAccessRpc({ actorId: mockUser.current.id, ...options });
  for (const key of keys) db.seed("access_group_members", { group_id: access.groupId(key), employee_id: person.id });
  return access;
}

describe("Settings > Access: who may open it", () => {
  it("is not offered to anyone else, by menu or by address", async () => {
    mockUser.current = makeEmployee({ name: "Rank And File", accessRights: { purchasing: "full", finance: "full" } });
    renderSettings("?tab=access&view=group");

    await screen.findByText("App preferences");
    expect(screen.queryByRole("button", { name: /^Access/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^Access/, hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByTestId("access-settings")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("?tab=general"));
  });

  it.each([
    ["HR", makeHrEmployee],
    ["a Super Admin", makeSuperAdmin],
  ])("opens for %s", async (_who, make) => {
    mockUser.current = make({ name: "Viewer" });
    stubAccessRpc();
    renderSettings();

    expect(await card("access-settings")).toBeInTheDocument();
  });
});

describe("Settings > Access: by person", () => {
  beforeEach(() => {
    mockUser.current = makeHrEmployee({ name: "Hr Viewer" });
  });

  it("shows what they can open and which group gives it, with the person in the address", async () => {
    const person = makeEmployee({ name: "Ana Reyes" });
    seedAccess(person, ["finance", "retail"]);
    const user = setupUser();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Choose a person" }));
    await user.click(await screen.findByRole("button", { name: "Ana Reyes" }));

    const rights = await card("access-rights");
    expect(within(rights).getByText("Full access · from Finance")).toBeInTheDocument();
    expect(within(rights).getByText("Full access · from Retail")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent(`person=${person.id}`);
  });

  it("adds and removes a group at once, with no confirmation, and the history says who", async () => {
    const person = makeEmployee({ name: "Ana Reyes" });
    const { groupId } = seedAccess(person, ["retail"]);
    const user = setupUser();
    renderSettings(`?tab=access&person=${person.id}`);

    await user.click(await screen.findByRole("switch", { name: "Finance" }));
    await waitFor(() => expect(groupsOf(person.id)).toContain(groupId("finance")));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await waitFor(() => expect(screen.getByRole("switch", { name: "Retail" })).not.toHaveAttribute("aria-disabled", "true"));
    await user.click(screen.getByRole("switch", { name: "Retail" }));
    await waitFor(() => expect(groupsOf(person.id)).toEqual([groupId("finance")]));

    const history = await card("access-history");
    await waitFor(() => expect(within(history).getAllByTestId("access-history-entry")).toHaveLength(2));
    expect(history).toHaveTextContent("Hr Viewer removed Ana Reyes from Retail");
    expect(history).toHaveTextContent("Hr Viewer added Ana Reyes to Finance");
  });

  it("shows a group the viewer may not give as locked, with the reason", async () => {
    const person = makeEmployee({ name: "Ana Reyes" });
    seedAccess(person, [], { refusals: () => ({ super_admin: ONLY_SA }) });
    renderSettings(`?tab=access&person=${person.id}`);

    expect(await screen.findByRole("switch", { name: "Super Admin" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("img", { name: `Locked: ${ONLY_SA}` })).toBeInTheDocument();
    expect(screen.queryByText(ONLY_SA)).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Retail" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("shows HR the sign-off lists they are on, read only", async () => {
    const person = makeEmployee({ name: "Ana Reyes" });
    seedAccess(person);
    db.seed("ipas_signer_lists", { list_key: "request_approvers", employee_id: person.id });
    db.seed("costing_signer_lists", { list_key: "evaluation", employee_id: person.id });
    renderSettings(`?tab=access&person=${person.id}`);

    const lists = await card("access-signoff-lists");
    expect(await within(lists).findByTestId("access-list-request_approvers")).toBeInTheDocument();
    expect(within(lists).getByTestId("access-list-evaluation")).toBeInTheDocument();
    expect(within(lists).queryByTestId("access-list-final_acquire")).not.toBeInTheDocument();
    expect(within(lists).queryByRole("switch")).not.toBeInTheDocument();
  });

  it("lets a Super Admin change the sign-off lists", async () => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
    const person = makeEmployee({ name: "Ana Reyes" });
    const other = makeEmployee({ name: "Other Signer" });
    seedAccess(person);
    db.seed("ipas_signer_lists", { list_key: "request_approvers", employee_id: other.id });
    stubIpasRpcs({ actorId: mockUser.current.id, superAdmin: true });
    const user = setupUser();
    renderSettings(`?tab=access&person=${person.id}`);

    const lists = await card("access-signoff-lists");
    await user.click(within(await within(lists).findByTestId("access-list-request_approvers")).getByRole("switch"));

    await waitFor(() =>
      expect(db.rows("ipas_signer_lists").map((l) => l.employee_id).sort()).toEqual([other.id, person.id].sort()),
    );
  });

  it("puts a Commission Final Approver at the empty place", async () => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
    const person = makeEmployee({ name: "Ana Reyes" });
    const other = makeEmployee({ name: "Other Signer" });
    seedAccess(person);
    db.seed("ipas_signer_lists", { list_key: "commission_final_approvers", employee_id: other.id, place: 2 });
    stubIpasRpcs({ actorId: mockUser.current.id, superAdmin: true });
    const user = setupUser();
    renderSettings(`?tab=access&person=${person.id}`);

    const item = async () => within(await card("access-signoff-lists")).findByTestId("access-list-commission_final_approvers");
    await user.click(within(await item()).getByRole("switch"));
    expect(await within(await item()).findByText("Decides first")).toBeInTheDocument();
    expect(db.rows("ipas_signer_lists").find((l) => l.employee_id === other.id).place).toBe(2);
  });

  it("offers no place to a third Commission Final Approver", async () => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
    const person = makeEmployee({ name: "Ana Reyes" });
    seedAccess(person);
    for (const place of [1, 2]) db.seed("ipas_signer_lists", { list_key: "commission_final_approvers", employee_id: makeEmployee({ name: `Approver ${place}` }).id, place });
    renderSettings(`?tab=access&person=${person.id}`);

    const item = await within(await card("access-signoff-lists")).findByTestId("access-list-commission_final_approvers");
    expect(within(item).getByRole("switch")).toHaveAttribute("aria-disabled", "true");
  });
});

describe("Settings > Access: by group and history", () => {
  beforeEach(() => {
    mockUser.current = makeHrEmployee({ name: "Hr Viewer" });
  });

  it("shows what the group gives and who is in it, and adds and removes people", async () => {
    const ana = makeEmployee({ name: "Ana Reyes" });
    const ben = makeEmployee({ name: "Ben Cruz" });
    const { groupId } = seedAccess(ana, ["retail"]);
    const user = setupUser();
    renderSettings(`?tab=access&view=group&group=${groupId("retail")}`);

    expect(await within(await card("access-group-rights")).findByText("Full access")).toBeInTheDocument();
    const people = await card("access-group-people");
    expect(await within(people).findByText("Ana Reyes")).toBeInTheDocument();

    await waitFor(() => expect(within(people).getByRole("button", { name: "Add person" })).toBeEnabled());
    await user.click(within(people).getByRole("button", { name: "Add person" }));
    await user.click(await screen.findByRole("button", { name: "Ben Cruz" }));
    await waitFor(() => expect(groupsOf(ben.id)).toEqual([groupId("retail")]));

    await user.click(await within(people).findByRole("button", { name: "Remove Ana Reyes" }));
    await waitFor(() => expect(groupsOf(ana.id)).toEqual([]));
  });

  it("locks a whole group the viewer may not give, with the reason", async () => {
    const ana = makeEmployee({ name: "Ana Reyes" });
    const { groupId } = seedAccess(ana, ["super_admin"], { refusals: () => ({ super_admin: ONLY_SA, finance: OWN }) });
    renderSettings(`?tab=access&view=group&group=${groupId("super_admin")}`);

    const people = await card("access-group-people");
    expect(await within(people).findByRole("img", { name: `Locked: ${ONLY_SA}` })).toBeInTheDocument();
    expect(await within(people).findByText("Ana Reyes")).toBeInTheDocument();
    expect(within(people).queryByRole("button", { name: "Remove Ana Reyes" })).not.toBeInTheDocument();
    expect(within(people).queryByRole("button", { name: "Add person" })).not.toBeInTheDocument();
  });

  it('names a change nobody signed in made as "System"', async () => {
    const ana = makeEmployee({ name: "Ana Reyes" });
    const { groupId } = seedAccess(ana);
    db.seed("access_log", { employee_id: ana.id, group_id: groupId("sales"), group_name: "Sales", action: "added", actor_id: null });
    renderSettings("?tab=access&view=history");

    expect(await screen.findByTestId("access-history-entry")).toHaveTextContent("System added Ana Reyes to Sales");
  });
});

describe("Settings > Access: making and changing a group (#1837)", () => {
  const groupNamed = (name) => db.rows("access_groups").find((g) => g.name === name);
  const rightsOf = (id) =>
    Object.fromEntries(db.rows("access_group_rights").filter((r) => r.group_id === id).map((r) => [r.right_key, r.level]));

  it("offers HR nothing to change a group with", async () => {
    mockUser.current = makeHrEmployee({ name: "Hr Viewer" });
    const { groupId } = stubAccessRpc();
    renderSettings(`?tab=access&view=group&group=${groupId("retail")}`);

    const rights = await card("access-group-rights");
    expect(within(rights).getByText("Full access")).toBeInTheDocument();
    for (const name of ["New group", "Edit", "Remove"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("lets a Super Admin make a group from the list of rights, with a level where there are two", async () => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
    stubAccessRpc();
    const user = setupUser();
    renderSettings("?tab=access&view=group");

    await user.click(await screen.findByRole("button", { name: "New group" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name/), "Finance viewers");
    await user.type(within(dialog).getByLabelText("Short description"), "Looks only.");
    await user.click(within(dialog).getByRole("switch", { name: "Finance" }));
    await user.click(within(dialog).getByRole("switch", { name: "Retail" }));
    expect(within(dialog).queryByRole("combobox", { name: "Retail level" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("combobox", { name: "Finance level" }));
    await user.click(await screen.findByRole("option", { name: "View only" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(groupNamed("Finance viewers")).toMatchObject({ description: "Looks only." }));
    expect(rightsOf(groupNamed("Finance viewers").id)).toEqual({ finance: "view", retail: "full" });
    const rights = await card("access-group-rights");
    expect(await within(rights).findByText("View only")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent(`group=${groupNamed("Finance viewers").id}`));
  });

  it("renames and changes a group, and keeps the Super Admin group its right", async () => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
    const { groupId } = stubAccessRpc();
    const user = setupUser();
    renderSettings(`?tab=access&view=group&group=${groupId("super_admin")}`);

    const rights = await card("access-group-rights");
    expect(within(rights).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    await user.click(within(rights).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("switch", { name: "Super Admin" })).toHaveAttribute("aria-disabled", "true");
    const name = within(dialog).getByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, "Owners");
    await user.click(within(dialog).getByRole("switch", { name: "HR" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(groupNamed("Owners")?.id).toBe(groupId("super_admin")));
    expect(rightsOf(groupId("super_admin"))).toEqual({ super_admin: "full", hr: "full" });
  });

  it("says how many people are in a group before removing it", async () => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
    const ana = makeEmployee({ name: "Ana Reyes" });
    const { groupId } = seedAccess(ana, ["retail"]);
    const retail = groupId("retail");
    const user = setupUser();
    renderSettings(`?tab=access&view=group&group=${retail}`);

    await within(await card("access-group-people")).findByText("Ana Reyes");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("1 person is in it.");
    await user.click(within(dialog).getByRole("button", { name: "Remove group" }));

    await waitFor(() => expect(db.rows("access_groups").some((g) => g.id === retail)).toBe(false));
    expect(groupsOf(ana.id)).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId("access-group-rights")).not.toBeInTheDocument());
  });

  it("shows what happened to a group in the history", async () => {
    mockUser.current = makeHrEmployee({ name: "Hr Viewer" });
    stubAccessRpc();
    db.seed("access_log", {
      group_id: "00000000-0000-4000-8000-00000000abcd",
      group_name: "Viewers",
      action: "group_rights_changed",
      detail: "Retail → Finance (View only), Retail",
      actor_id: null,
    });
    renderSettings("?tab=access&view=history");

    expect(await screen.findByTestId("access-history-entry")).toHaveTextContent(
      "System changed what Viewers gives: Retail → Finance (View only), Retail",
    );
  });
});
