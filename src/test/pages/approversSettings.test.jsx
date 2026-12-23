import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi, beforeEach } from "vitest";

import SettingsPage from "@/pages/settings/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee, makeSuperAdmin } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubRpc } from "@/test/msw/server";
import { updateRow } from "@/test/db/store";
import { stubIpasRpcs } from "@/test/stubs/ipasRpc";

/**
 * Settings > Approvers (#1512, spec #1508): every approver list on one screen for Super Admins, the steps of a
 * Approval type, Heads and HR, and the history. The database decides who may write (policy 1512); this is
 * what the screen offers each person.
 */
const mockUser = vi.hoisted(() => ({ current: null }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, logout: vi.fn() }),
}));

const renderApprovers = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={["/settings?tab=approvers"]}>
      <SettingsPage />
    </MemoryRouter>,
  );

const seedType = (steps = {}) => {
  db.seed("approval_types", { key: "request_approval", module: "purchasing", label: "Request approval", no_blocks: false, blocks_editable: false, can_change: true, notify_base: "PURCHASE_REQUEST_APPROVAL" });
  db.seed("approval_steps", { type_key: "request_approval", key: "approve", position: 1, word: "Approve", who_kind: "list", who_ref: "request_approvers", answers: ["approved", "declined"], people_needed: 1, enabled: true, locked: true, ...steps });
};

describe("Settings > Approvers", () => {
  beforeEach(() => {
    mockUser.current = makeSuperAdmin({ name: "Root Access" });
  });

  it("offers the tab to a Super Admin only", async () => {
    mockUser.current = makeEmployee({ name: "Rank And File", accessRights: { purchasing: "full" } });
    renderApprovers();
    await screen.findByText("App preferences");
    expect(screen.queryByRole("tab", { name: "Approvers", hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByTestId("approvers-settings")).not.toBeInTheDocument();
  });

  it("shows every list in its module, with who is on it, and the lists that are not approvers under Other lists", async () => {
    const buyer = makeEmployee({ name: "Request Approver" });
    const decider = makeEmployee({ name: "Bid Decider" });
    db.seed("ipas_signer_lists", { list_key: "request_approvers", employee_id: buyer.id });
    db.seed("costing_signer_lists", { list_key: "final_acquire", employee_id: decider.id });
    renderApprovers();

    const purchasing = await screen.findByTestId("approvers-group-purchasing");
    expect(await within(within(purchasing).getByTestId("approver-list-request_approvers")).findByText("Request Approver")).toBeInTheDocument();
    expect(within(purchasing).getByTestId("approver-list-s7_approved")).toBeInTheDocument();
    expect(within(purchasing).getByTestId("approver-list-transmittal_check_by")).toBeInTheDocument();
    const costing = screen.getByTestId("approvers-group-costing");
    expect(await within(within(costing).getByTestId("approver-list-final_acquire")).findByText("Bid Decider")).toBeInTheDocument();
    expect(within(costing).getByTestId("approver-list-evaluation")).toBeInTheDocument();
    const other = screen.getByTestId("approvers-other-lists");
    for (const key of ["payers", "transmittal_logistics", "markup"]) {
      expect(within(other).getByTestId(`approver-list-${key}`)).toBeInTheDocument();
    }
  });

  it("writes an IPAS-side list and a Costing-side list to the table each lives in", async () => {
    const one = makeEmployee({ name: "Request Approver" });
    const two = makeEmployee({ name: "Bid Decider" });
    db.seed("ipas_signer_lists", { list_key: "request_approvers", employee_id: one.id });
    db.seed("costing_signer_lists", { list_key: "final_acquire", employee_id: two.id });
    stubIpasRpcs({ actorId: mockUser.current.id, superAdmin: true });
    const user = setupUser();
    renderApprovers();

    const ipasList = await screen.findByTestId("approver-list-request_approvers");
    await user.click(await within(ipasList).findByRole("button", { name: "Remove Request Approver" }));
    await waitFor(() => expect(db.rows("ipas_signer_lists").filter((l) => l.list_key === "request_approvers")).toHaveLength(0));

    const costingList = screen.getByTestId("approver-list-final_acquire");
    await user.click(await within(costingList).findByRole("button", { name: "Remove Bid Decider" }));
    await waitFor(() => expect(db.rows("costing_signer_lists").filter((l) => l.list_key === "final_acquire")).toHaveLength(0));
  });

  it("keeps the two Commission Final Approvers at their places, and swaps them", async () => {
    const one = makeEmployee({ name: "First Decider" });
    const two = makeEmployee({ name: "Second Decider" });
    db.seed("ipas_signer_lists", { list_key: "commission_final_approvers", employee_id: two.id, place: 2 });
    db.seed("ipas_signer_lists", { list_key: "commission_final_approvers", employee_id: one.id, place: 1 });
    stubIpasRpcs({ actorId: mockUser.current.id, superAdmin: true });
    const user = setupUser();
    renderApprovers();

    const list = await screen.findByTestId("approver-list-commission_final_approvers");
    const place = (name) => within(within(list).getByRole("group", { name }));
    expect(await place("Decides first").findByText("First Decider")).toBeInTheDocument();
    expect(place("Second").getByText("Second Decider")).toBeInTheDocument();
    // Two people at most: a filled place offers no other.
    expect(within(list).queryByRole("button", { name: "Add person" })).not.toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: "Swap places" }));
    expect(await place("Decides first").findByText("Second Decider")).toBeInTheDocument();
    expect(place("Second").getByText("First Decider")).toBeInTheDocument();

    // Taking the first one off leaves the second where they are.
    await user.click(place("Decides first").getByRole("button", { name: "Remove Second Decider" }));
    expect(await within(list).findByText("Both people are needed.")).toBeInTheDocument();
    expect(place("Second").getByText("First Decider")).toBeInTheDocument();
    expect(db.rows("ipas_signer_lists").map((l) => [l.employee_id, l.place])).toEqual([[one.id, 2]]);
  });

  it("shows a type's steps, locked and with its block or warn fixed", async () => {
    seedType();
    renderApprovers();

    const steps = await screen.findByTestId("approval-steps-request_approval");
    const step = within(steps).getByTestId("approval-step-request_approval-approve");
    expect(within(step).getByText("1. Approve")).toBeInTheDocument();
    expect(within(step).getByRole("switch", { name: "Approve: on" })).toHaveAttribute("aria-disabled", "true");
    expect(within(step).getByRole("switch", { name: "Approve: two people" })).toHaveAttribute("aria-disabled", "true");
    expect(within(steps).getByRole("switch", { name: "Request approval: a no blocks" })).toHaveAttribute("aria-disabled", "true");
  });

  it("lets a Super Admin turn an unlocked step to two people", async () => {
    seedType({ locked: false });
    stubRpc("approval_set_step", ({ p_type, p_step, p_enabled, p_people_needed }) => {
      const row = db.internal.rowsOf("approval_steps").find((s) => s.type_key === p_type && s.key === p_step);
      updateRow("approval_steps", row, { enabled: p_enabled, people_needed: p_people_needed });
      return null;
    });
    const user = setupUser();
    renderApprovers();

    const toggle = await screen.findByRole("switch", { name: "Approve: two people" });
    expect(toggle).not.toHaveAttribute("aria-disabled", "true");
    await user.click(toggle);
    await waitFor(() => expect(db.rows("approval_steps")[0].people_needed).toBe(2));
  });

  it("shows heads and HR with a link to each employee", async () => {
    const head = makeEmployee({ name: "Dept Head", is_head: true, department: "SALES" });
    const hr = makeEmployee({ name: "HR Person", accessRights: { hr: "full" } });
    renderApprovers();

    const heads = await screen.findByTestId("approvers-heads");
    expect(await within(heads).findByText("Dept Head")).toBeInTheDocument();
    expect(within(heads).getByRole("link", { name: "Open Dept Head" })).toHaveAttribute("href", `/hr/management?employee=${head.id}`);
    const hrGroup = screen.getByTestId("approvers-hr");
    expect(await within(hrGroup).findByRole("link", { name: "Open HR Person" })).toHaveAttribute("href", `/hr/management?employee=${hr.id}`);
  });

  it("shows who changed the lists, newest first", async () => {
    const actor = makeEmployee({ name: "Root Access" });
    const added = makeEmployee({ name: "Co Approver" });
    db.seed("ipas_signer_list_log", { list_key: "markup", employee_id: added.id, action: "added", actor_id: actor.id, created_at: "2026-12-01T02:00:00.000Z" });
    renderApprovers();

    const entries = await within(await screen.findByTestId("approver-log")).findAllByTestId("approver-log-entry");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toHaveTextContent("Root Access added Co Approver to Markup list");
  });

  it("says in the history which place someone moved to", async () => {
    const actor = makeEmployee({ name: "Root Access" });
    const moved = makeEmployee({ name: "Second Decider" });
    db.seed("ipas_signer_list_log", { list_key: "commission_final_approvers", employee_id: moved.id, action: "moved", place: 1, actor_id: actor.id, created_at: "2026-12-01T02:00:00.000Z" });
    renderApprovers();

    const entry = await within(await screen.findByTestId("approver-log")).findByTestId("approver-log-entry");
    expect(entry).toHaveTextContent("Root Access moved Second Decider within Commission Final Approvers (Decides first)");
  });
});
