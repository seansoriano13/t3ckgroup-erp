import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReleaseConditions from "./ReleaseConditions";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";

const condition = (key, over = {}) => ({ key, done: false, by: null, at: null, collectedOn: null, canTick: false, canUndo: false, history: [], ...over });

const conditions = {
  opportunityId: "sor-1",
  eligible: true,
  ready: false,
  missing: ["full_collection", "hr_clearance", "contract_value"],
  conditions: [
    condition("full_collection", { canTick: true }),
    condition("finance_validation", {
      done: true,
      canTick: true,
      canUndo: true,
      by: { id: "f", name: "Fina Cruz" },
      at: "2026-04-02T03:00:00Z",
    }),
    condition("project_completion", {
      history: [{ by: { name: "Oly" }, at: "2026-04-01T03:00:00Z", undoneBy: { name: "Sam" }, undoneAt: "2026-04-03T03:00:00Z", reason: "Wrong project" }],
    }),
    condition("hr_clearance"),
    condition("management_approval"),
  ],
};

function show(data = conditions) {
  const calls = stubCommissionRpc({ conditions: data });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReleaseConditions opportunityId="sor-1" />
    </QueryClientProvider>,
  );
  return calls;
}
const row = (name) => screen.getByRole("listitem", { name });

describe("ReleaseConditions", () => {
  it("shows each of the five conditions, who and when, and past undos", async () => {
    show();
    await screen.findByRole("region", { name: "Release Conditions" });
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(within(row("Finance Validation")).getByText(/Fina Cruz · .*2026/)).toBeInTheDocument();
    expect(within(row("Project Completion")).getByText(/undone by Sam.*Wrong project/)).toBeInTheDocument();
    expect(within(row("Management Approval")).getByText("Waiting")).toBeInTheDocument();
    expect(screen.getByText("Also missing: Contract value")).toBeInTheDocument();
  });

  it("offers ticks only where the database allows them", async () => {
    show();
    await screen.findByRole("button", { name: "Tick Full Collection" });
    for (const name of ["Project Completion", "HR Clearance", "Management Approval"]) {
      expect(within(row(name)).queryByRole("button")).not.toBeInTheDocument();
    }
  });

  it("ticks Full Collection only with its date", async () => {
    const calls = show();
    const button = await screen.findByRole("button", { name: "Tick Full Collection" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Date the client finished paying"), { target: { value: "2026-03-05" } });
    fireEvent.click(button);
    await waitFor(() =>
      expect(calls.find((c) => c.name === "commission_tick_condition")?.args).toEqual({
        p_opportunity_id: "sor-1",
        p_condition: "full_collection",
        p_collected_on: "2026-03-05",
      }),
    );
  });

  it("offers no Undo once the database would refuse it, though the person may tick", async () => {
    show({ ...conditions, conditions: conditions.conditions.map((c) => ({ ...c, canUndo: false })) });
    await screen.findByRole("region", { name: "Release Conditions" });
    expect(screen.queryByRole("button", { name: /^Undo/ })).not.toBeInTheDocument();
  });

  it("says who can read an undo reason", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Undo Finance Validation" }));
    expect(screen.getByText("Everyone who can open this SOR can read the reason.")).toBeInTheDocument();
  });

  it("shows a cleared approval without a reason the viewer is not given", async () => {
    show({
      ...conditions,
      conditions: [condition("management_approval", {
        history: [{ by: { name: "Mara" }, at: "2026-04-01T03:00:00Z", undoneBy: { name: "Sam" }, undoneAt: "2026-04-03T03:00:00Z", reason: null }],
      })],
    });
    expect(await screen.findByText(/cleared by Sam on [^:]*$/)).toBeInTheDocument();
  });

  it("undoes only with a reason", async () => {
    const calls = show();
    fireEvent.click(await screen.findByRole("button", { name: "Undo Finance Validation" }));
    const confirm = screen.getByRole("button", { name: "Undo tick" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(screen.getByRole("group", { name: "Undo Finance Validation" })).getByLabelText(/^Reason/), { target: { value: "Figures changed" } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.name === "commission_undo_condition")?.args).toMatchObject({ p_condition: "finance_validation", p_reason: "Figures changed" }),
    );
  });
});
