import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";

import { stubRpc } from "@/test/msw/server";
import { renderWithProviders, setupUser } from "@/test/support";
import SimilarContracts from "./SimilarContracts";

const writes = { busy: false, run: (work) => work() };
const sor = (more = {}) => ({
  id: "a",
  sor_code: "SOR-0001",
  sales_reference: "S00001",
  title: "Rescue tripods",
  client: "Acme Rescue Supplies",
  done_on: "2025-03-04",
  days_taken: 53,
  days_late: 3,
  came_back: [{ product: "Winch", fault: "Cracked drum", state: "fixed" }],
  missing: [],
  added: null,
  reasons: { client: true, products: [], words: [], sale_type: null, size: false },
  ...more,
});
const mount = (answer) => {
  stubRpc("costing_similar_contracts", () => answer);
  return renderWithProviders(
    <MemoryRouter>
      <SimilarContracts opportunityId="bid" writes={writes} />
    </MemoryRouter>,
  );
};

describe("Similar finished contracts on the Bid Decision (#1991)", () => {
  it("lists why, how long it took and what came back, with no amount unless one was sent", async () => {
    const marked = vi.fn(() => null);
    stubRpc("costing_similar_mark", marked);
    mount({ items: [sor()], hidden: [], history: [] });
    const user = setupUser();

    expect(await screen.findByText("Same client")).toBeInTheDocument();
    expect(screen.getByText("Delivered 53 days after award, 3 days after the deadline.")).toBeInTheDocument();
    expect(screen.getByText("Came back: Winch: Cracked drum (fixed)")).toBeInTheDocument();
    expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Not similar: SOR-0001 · S00001" }));
    await waitFor(() => expect(marked).toHaveBeenCalledWith({ p_opportunity_id: "bid", p_similar_id: "a", p_action: "hidden" }));
  });

  it("says so in one line when nothing is similar, and lets one be added by hand", async () => {
    const marked = vi.fn(() => null);
    stubRpc("costing_similar_mark", marked);
    stubRpc("costing_similar_search", () => [sor({ id: "b", sor_code: "SOR-0002", sales_reference: null })]);
    mount({ items: [], hidden: [], history: [] });
    const user = setupUser();

    expect(await screen.findByText("No finished contract looks like this one.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a contract" }));
    await user.type(screen.getByLabelText("Find a finished SOR to add"), "tri");
    await user.click(await screen.findByRole("button", { name: "Add SOR-0002" }));
    await waitFor(() => expect(marked).toHaveBeenCalledWith({ p_opportunity_id: "bid", p_similar_id: "b", p_action: "added" }));
  });

  it("brings back one marked not similar", async () => {
    const marked = vi.fn(() => null);
    stubRpc("costing_similar_mark", marked);
    mount({ items: [], hidden: [sor()], history: [{ id: "h", action: "hidden", by: "Ana Cruz", at: "2025-04-01", sor_code: "SOR-0001" }] });
    const user = setupUser();

    await user.click(await screen.findByRole("button", { name: "Show changes" }));
    expect(screen.getByText(/Marked not similar: SOR-0001\. Ana Cruz/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show again: SOR-0001 · S00001" }));
    await waitFor(() => expect(marked).toHaveBeenCalledWith({ p_opportunity_id: "bid", p_similar_id: "a", p_action: "shown" }));
  });
});
