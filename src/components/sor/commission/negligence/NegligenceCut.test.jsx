import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import * as AuthContext from "../../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { commissionService } from "../../../../services/commissionService";
import { negligenceService } from "../../../../services/negligenceService";
import NegligenceCase from "./NegligenceCase";
import NegligenceRatesSection from "./NegligenceRatesSection";

// Every percentage here is made up.
const show = (ui) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
beforeEach(() => vi.restoreAllMocks());

describe("the negligence rates on the Formula tab (#1910)", () => {
  const section = (canEdit) => {
    vi.spyOn(commissionService, "getDepartments").mockResolvedValue([{ id: "d-1", name: "Operations" }, { id: "d-2", name: "Sales" }]);
    vi.spyOn(negligenceService, "getRates").mockResolvedValue({ "d-1": { minor: 7.5, major: 40 } });
    const calls = stubCommissionRpc();
    show(<NegligenceRatesSection canEdit={canEdit} />);
    return calls;
  };

  it("shows what each department has typed and what is missing, to everyone, without a way to change it", async () => {
    section(false);
    expect(await screen.findByText("Minor 7.5% · Major 40%")).toBeInTheDocument();
    expect(screen.getByText("2 of 4")).toBeInTheDocument();
    expect(screen.getByText("Not typed yet. A release that needs one can't be approved.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("lets a Super Admin type one department's rates, and leaves a blank one untyped", async () => {
    const calls = section(true);
    fireEvent.click(await screen.findByRole("button", { name: /Operations/ }));
    const save = screen.getByRole("button", { name: "Save" });
    const major = screen.getByLabelText("Operations, Major, percent off");
    expect(major).toHaveValue(40);
    fireEvent.change(major, { target: { value: "101" } });
    expect(save).toBeDisabled();
    fireEvent.change(major, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Operations, Critical, percent off"), { target: { value: "0" } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.name === "commission_set_negligence_rates")?.args).toEqual({
      p_department_id: "d-1", p_rates: [{ level: "minor", percent: 7.5 }, { level: "moderate", percent: null }, { level: "major", percent: null }, { level: "critical", percent: 0 }],
    }));
  });
});

describe("what a decided case did (#1910)", () => {
  const [LENA, OMAR] = [{ id: "lena", name: "Lena Torres" }, { id: "omar", name: "Omar Reyes" }];
  const MAY = { kind: "may", year: 2027, status: "released" };
  const NOVEMBER = { kind: "november", year: 2027, status: "approved" };
  const block = async (outcome, { viewer = "lena", whole = false } = {}) => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: viewer } });
    stubCommissionRpc({
      negligenceCase: {
        id: "case-1", opportunityId: "sor-1", sorCode: "SOR-12", projectTitle: "Tents", department: "Operations", wholeDepartment: whole,
        status: "decided", levelFiled: "minor", happenedOn: "2027-05-02", description: "Two crates fell.", proof: [], filedBy: OMAR, filedOn: "2027-05-04", answerUntil: "2027-05-09",
        people: whole ? [LENA, OMAR].map((employee) => ({ employee, answeredAt: null })) : [{ employee: LENA, answeredAt: null }],
        decision: { level: "major", reason: "Both sides read.", at: "2027-05-10T02:00:00Z", by: OMAR, second: null }, asked: null, needsBoth: {}, canAnswer: false, canDecide: false, canWithdraw: false,
        history: [{ action: "filed", detail: { level: "minor" }, reason: null, at: "2027-05-04T02:00:00Z", by: OMAR }], outcome,
      },
    });
    show(<NegligenceCase caseId="case-1" />);
    const region = within(await screen.findByRole("region", { name: "What it does to the commission" }));
    return { text: region.getByText(/./, { selector: "p" }).textContent, lines: region.queryAllByRole("listitem").map((li) => li.textContent) };
  };

  it.each([
    ["before the start day", { state: "before_start", startsOn: "2027-04-01" }, "No amount: it happened before Apr 1, 2027, the day cuts start."],
    ["paid outside the app", { state: "paid_outside" }, "No amount: this SOR was paid outside the app."],
    ["without a rate", { state: "no_rate" }, "No amount yet: the Major rate of Operations is not typed. A Super Admin types it on the Formula tab."],
    ["at a rate of zero", { state: "lowered", percent: 0, release: MAY, people: [] }, "No amount: the Major rate of Operations is 0%."],
    ["on no release yet", { state: "not_on_release", percent: 40 }, "It takes 40% off your share on this SOR once the SOR is on a release."],
    ["on a release from before cuts start", { state: "before_cycle", startsOn: "2027-04-01", earlierCycle: true, percent: 40, release: MAY, people: [] }, "Nothing is taken on the May 2027 release: its Commission Cycle started before Apr 1, 2027, the day cuts start. The cut comes from the next release with cuts that pays you. Without one, nothing is taken."],
    ["with no share there any more", { state: "lowered", percent: 40, release: MAY, people: [] }, "No amount: you have no share in Operations on this SOR."],
    ["after a release that paid them nothing", { state: "after_payment", percent: 40, release: MAY, people: [] }, "This SOR was already paid on the May 2027 release, which paid you nothing for it. Nothing is taken."],
  ])("%s", async (_what, outcome, text) => {
    expect(await block(outcome)).toEqual({ text, lines: [] });
  });

  it("on the SOR's own release, to the person and to their head", async () => {
    const outcome = { state: "lowered", percent: 40, release: { ...MAY, status: "draft" }, people: [{ employee: LENA, amount: 125.5 }] };
    expect(await block(outcome)).toEqual({
      text: "It takes 40% off your share on this SOR, on the May 2027 release. It is fixed when that release is approved.", lines: ["You: ₱125.50 less"],
    });
  });

  it("without amounts to HR", async () => {
    expect(await block({ state: "lowered", percent: 40, release: MAY }, { viewer: "hr" })).toEqual({
      text: "It took 40% off the share of Lena Torres on this SOR, on the May 2027 release.", lines: [],
    });
  });

  it("taken from a later release, with what was dropped, and still to be taken from someone else", async () => {
    const people = [
      { employee: LENA, amount: 500, percent: 40, taken: 320.25, release: NOVEMBER },
      { employee: OMAR, amount: 80 },
    ];
    expect(await block({ state: "after_payment", percent: 40, release: MAY, people }, { viewer: "fay", whole: true })).toEqual({
      text: "This SOR was already paid on the May 2027 release. The cut comes from the next release that pays each person. Without one, nothing is taken.",
      lines: [
        "Lena Torres: ₱320.25 taken from the November 2027 release. There was no more to take, so the other ₱179.75 is dropped",
        "Omar Reyes: ₱80.00 to be taken",
      ],
    });
  });
});
