/** The won projects (#1905): what each kind of viewer sees of the list, and what a row opens. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { renderWithProviders, setupUser } from "@/test/support";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";
import { pesosIn } from "@/test/stubs/sorCommissionView";
import WonProjectsTab from "./WonProjectsTab";

const row = (over) => ({
  id: "sor-1", sorNo: "SOR-1", projectTitle: "Tents for a camp", clientName: "Sample Camp Club", stage: "Delivery",
  contractDate: "2027-05-04", collectedOn: "2027-08-19", unrated: false, mine: null,
  schedule: { onRelease: true, paidOutside: false, release: { kind: "november", year: 2027, status: "draft" }, waiting: [], lateFor: null },
  ...over,
});
const waiting = { onRelease: false, paidOutside: false, release: { kind: "may", year: 2028, status: null }, waiting: ["conditions"], lateFor: null };
const answer = (rows, over) => ({ fullView: false, total: rows.length, rows, ...over });

const opened = vi.fn();
const show = (wonProjects) => {
  window.addEventListener("OPEN_ENTITY_DETAILS", opened);
  const calls = stubCommissionRpc({ wonProjects });
  renderWithProviders(<WonProjectsTab />);
  return calls;
};
const asked = (calls) => calls.filter((c) => c.name === "commission_won_projects").map((c) => c.args);
const rowOf = async (name) => within((await screen.findByText(name)).closest("tr"));

afterEach(() => {
  window.removeEventListener("OPEN_ENTITY_DETAILS", opened);
  opened.mockClear();
});

describe("WonProjectsTab", () => {
  it("shows each project's Stage, dates and release, and no amount to someone with no share", async () => {
    show(answer([row(), row({ id: "sor-2", sorNo: "SOR-2", projectTitle: "Camp stoves", collectedOn: null, schedule: waiting })]));
    const paid = (await screen.findByText("Tents for a camp")).closest("tr");
    for (const text of ["SOR-1", "Sample Camp Club", "Delivery", "May 4, 2027", "Aug 19, 2027", "November 2027", "Draft", "No share"]) expect(paid).toHaveTextContent(text);
    const open = await rowOf("Camp stoves");
    expect(open.getByText("Not yet")).toBeInTheDocument();
    expect(open.getByText("May 2028")).toBeInTheDocument();
    expect(open.getByText("expected")).toBeInTheDocument();
    expect(pesosIn(document.body.textContent)).toEqual([]);
    expect(screen.queryByRole("columnheader", { name: "Contract value" })).not.toBeInTheDocument();
  });

  it("says why a project joins a later release than its cycle's", async () => {
    show(answer([row({ schedule: { ...waiting, waiting: ["release_closed"], lateFor: { kind: "november", year: 2027 } } })]));
    expect((await rowOf("Tents for a camp")).getByText("The November 2027 release was already approved, so it joins the next one")).toBeInTheDocument();
  });

  it("shows the viewer's own amount, less what was taken off it, and says when there is no rate", async () => {
    show(answer([
      row({ mine: { amount: 1496.25, paid: 1496.25 } }),
      row({ id: "sor-2", projectTitle: "Camp stoves", mine: { amount: 200, paid: 100 } }),
      row({ id: "sor-3", projectTitle: "Old lanterns", unrated: true }),
    ]));
    expect((await rowOf("Tents for a camp")).getByText("₱1,496.25")).toBeInTheDocument();
    expect((await rowOf("Camp stoves")).getByText("₱100.00")).toHaveAttribute("title", "₱200.00 before it was lowered. Open the project to see why.");
    expect((await rowOf("Old lanterns")).getByText("No rate yet")).toBeInTheDocument();
  });

  it("has the contract value and the pool for the full view", async () => {
    show(answer([row({ contractValue: 1100000, commissionPool: 28500 })], { fullView: true }));
    const paid = await rowOf("Tents for a camp");
    expect(paid.getByText("₱1,100,000.00")).toBeInTheDocument();
    expect(paid.getByText("₱28,500.00")).toBeInTheDocument();
  });

  it("opens the SOR window on its Commission view, by mouse or keyboard", async () => {
    show(answer([row()]));
    const user = setupUser();
    await user.click(await screen.findByText("Tents for a camp"));
    (await screen.findByText("Tents for a camp")).closest("tr").focus();
    await user.keyboard("{Enter}");
    const detail = { id: "sor-1", type: "OPPORTUNITY", view: "commission" };
    expect(opened.mock.calls.map(([event]) => event.detail)).toEqual([detail, detail]);
  });

  it("asks the database for the next page, and for a search from its first page", async () => {
    const calls = show(answer([row()], { total: 60 }));
    const user = setupUser();
    await screen.findByText("Tents for a camp");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await user.type(screen.getByLabelText("Find a project"), " stoves ");
    await waitFor(() =>
      expect(asked(calls)).toEqual([
        { p_search: null, p_page: 1, p_page_size: 25 },
        { p_search: null, p_page: 2, p_page_size: 25 },
        { p_search: "stoves", p_page: 1, p_page_size: 25 },
      ]),
    );
  });

  it("says so when nothing is won, nothing matches, or it cannot load", async () => {
    show(answer([]));
    expect(await screen.findByText("No project has a PO date yet")).toBeInTheDocument();
    await setupUser().type(screen.getByLabelText("Find a project"), "zzz");
    expect(await screen.findByText("No won project matches")).toBeInTheDocument();
  });

  it("says it could not load", async () => {
    stubCommissionRpc();
    stubRpc("commission_won_projects", () => {
      throw Object.assign(new Error(), { pgrst: { code: "XX000", message: "Down" } });
    });
    renderWithProviders(<WonProjectsTab />);
    expect(await screen.findByText("Couldn't load the won projects")).toBeInTheDocument();
  });
});
