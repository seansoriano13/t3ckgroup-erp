import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import * as AuthContext from "../../../../context/AuthContext";
import { stubCommissionRpc } from "@/test/stubs/commissionRpc";
import { stubRpc } from "@/test/msw/server";
import { pgrstError } from "@/test/db/schema";
import { chooseOption } from "@/test/support";
import { approvalService } from "../../../../services/approvalService";
import { privateFileService } from "../../../../services/privateFileService";
import { APPROVAL_TYPES } from "../../../../pages/approvals/_components/approvalTypes";
import { NOTIFICATION_TARGETS } from "../../../../utils/notificationTargets";
import NegligenceCase from "./NegligenceCase";
import NegligenceCases from "./NegligenceCases";
import { HISTORY, caseAbout } from "./negligenceView";

const person = (id, name) => ({ id, name });
const LENA = person("lena", "Lena Torres");
const BRUNO = person("bruno", "Bruno Diaz");
const FIRST = person("first", "Nadia Cruz");
const SECOND = person("second", "Omar Reyes");
const PDF = { path: "bruno/1-photo.pdf", bucket: "negligence-case-files", name: "photo.pdf", type: "application/pdf", bytes: 10 };

const oneCase = (values = {}) => ({
  id: "case-1", opportunityId: "sor-1", sorCode: "SOR-12", projectTitle: "Tents", department: "Operations", wholeDepartment: false,
  status: "answering", levelFiled: "major", happenedOn: "2027-05-02", description: "Two crates fell.", proof: [PDF],
  filedBy: BRUNO, filedOn: "2027-05-04", answerUntil: "2027-05-09", daysLeft: 3,
  people: [{ employee: LENA, answeredAt: null }], decision: null, asked: null, needsBoth: { critical: true, other: false },
  canAnswer: false, canDecide: false, canWithdraw: false,
  history: [{ action: "filed", detail: { level: "major" }, reason: null, at: "2027-05-04T02:00:00Z", by: BRUNO }],
  ...values,
});
const answered = [{ employee: LENA, answeredAt: "2027-05-05T02:00:00Z", answer: "The mark was not there.", files: [] }];
const summary = (values = {}) => ({ id: "case-1", status: "answering", level: "major", department: "Operations", wholeDepartment: false, people: [LENA], happenedOn: "2027-05-02", filedOn: "2027-05-04", answerUntil: "2027-05-09", ...values });
const approval = (step) => ({
  approval_id: "a1", type: "negligence_case", state: "waiting", current_step: step === "second" ? 2 : 1, can_answer: true, answers: [],
  steps: [{ key: "decide", position: 1, word: "Decide", answers: ["approved", "declined"] }, ...(step === "second" ? [{ key: "second", position: 2, word: "Second decision", answers: ["approved", "returned"] }] : [])],
});

function show(ui, viewer, stubs) {
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: viewer } });
  const calls = stubCommissionRpc(stubs);
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, ...view };
}
const showCase = async (viewer, values) => {
  const shown = show(<NegligenceCase caseId="case-1" />, viewer, { negligenceCase: oneCase(values) });
  await screen.findByRole("heading", { name: /^Case about/ });
  return shown;
};
const sent = (calls, name) => calls.find((c) => c.name === name)?.args;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(privateFileService, "withUrls").mockImplementation(async (files) => files.map((f) => ({ ...f, url: `https://files.test/${f.name}` })));
  vi.spyOn(approvalService, "forRecord").mockResolvedValue(null);
});

describe("Negligence Cases on an SOR's Commission view", () => {
  it("draws nothing for someone who may read none and file none", async () => {
    const { calls, container } = show(<NegligenceCases opportunityId="sor-1" />, "ana");
    await waitFor(() => expect(calls.some((c) => c.name === "commission_negligence_cases")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it("lists the reader's cases, with no way to file for the person named", async () => {
    show(<NegligenceCases opportunityId="sor-1" />, "lena", {
      negligenceCases: { files: [], cases: [summary(), summary({ id: "case-2", status: "dismissed" }), summary({ id: "case-3", status: "decided", level: "minor", wholeDepartment: true })] },
      negligenceCase: oneCase(),
    });
    const rows = within(await screen.findByRole("region", { name: "Negligence Cases" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Case about Lena Torres.*Major.*Waiting for an answer/),
      expect.stringMatching(/Dismissed/),
      expect.stringMatching(/Case about everyone in Operations.*Decided: Minor/),
    ]);
    expect(screen.queryByRole("button", { name: "File a case" })).not.toBeInTheDocument();
    fireEvent.click(within(rows[0]).getByRole("button"));
    expect(await screen.findByText("Two crates fell.")).toBeInTheDocument();
  });

  it("files a case once every field and a proof file are there", async () => {
    const upload = vi.spyOn(privateFileService, "upload").mockResolvedValue(PDF);
    const { calls } = show(<NegligenceCases opportunityId="sor-1" />, "bruno", {
      negligenceCases: { files: [{ id: "d-ops", name: "Operations", people: [LENA, BRUNO] }], cases: [] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "File a case" }));
    const dialog = await screen.findByRole("dialog");
    const user = userEvent.setup();
    const pick = (label, option) => chooseOption(user, within(dialog).getByRole("combobox", { name: label }), option);
    const button = within(dialog).getByRole("button", { name: "File case" });
    await pick(/Who it is about/, "The whole department");
    expect(await within(dialog).findByText(/Only when no one person is to blame/)).toBeInTheDocument();
    await pick(/Who it is about/, "Lena Torres");
    await pick(/Level/, "Critical");
    fireEvent.change(within(dialog).getByLabelText(/Day it happened/), { target: { value: "2020-05-02" } });
    fireEvent.change(within(dialog).getByLabelText(/What happened/), { target: { value: " Two crates fell. " } });
    expect(button).toBeDisabled();
    fireEvent.change(document.querySelector("input[type=file]"), { target: { files: [new File(["x"], "photo.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(button).toBeEnabled());
    // A day that has not come yet is refused here too.
    fireEvent.change(within(dialog).getByLabelText(/Day it happened/), { target: { value: "2999-01-01" } });
    expect(button).toBeDisabled();
    expect(within(dialog).getByText("This day has not come yet.")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/Day it happened/), { target: { value: "2020-05-02" } });
    fireEvent.click(button);
    await waitFor(() => expect(sent(calls, "commission_file_negligence_case")).toEqual({
      p_opportunity_id: "sor-1", p_department_id: "d-ops", p_employee_id: "lena", p_level: "critical",
      p_happened_on: "2020-05-02", p_description: "Two crates fell.", p_files: [PDF],
    }));
    expect(upload.mock.calls[0].slice(0, 2)).toEqual(["negligence-case-files", "bruno"]);
  });
});

describe("one Negligence Case", () => {
  it("says the same for a case that is not there and one that is not theirs", async () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "ana" } });
    stubRpc("commission_negligence_case", () => { throw pgrstError("P0002", "That case was not found."); });
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><NegligenceCase caseId="case-1" /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("Not found, or not yours to see")).toBeInTheDocument();
  });

  it("offers a retry when it did not load", async () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "ana" } });
    stubRpc("commission_negligence_case", () => { throw pgrstError("XX000", "cache lookup failed"); });
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><NegligenceCase caseId="case-1" /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("Couldn't load this case")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/cache lookup/)).not.toBeInTheDocument();
  });

  it("lets the person named answer once, after a question, and counts the days", async () => {
    const { calls } = await showCase("lena", { canAnswer: true });
    expect(screen.getByRole("heading", { name: "Case about you" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Give your side by May 9, 2027. 3 days left.");
    expect(await screen.findByRole("link", { name: /photo.pdf/ })).toHaveAttribute("href", "https://files.test/photo.pdf");
    const send = screen.getByRole("button", { name: "Send my answer" });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Your side" }), { target: { value: "The mark was not there." } });
    fireEvent.click(send);
    const question = await screen.findByRole("dialog");
    expect(question).toHaveTextContent("You can answer once");
    fireEvent.click(within(question).getByRole("button", { name: "Send my answer" }));
    await waitFor(() => expect(sent(calls, "commission_answer_negligence_case")).toEqual({ p_case_id: "case-1", p_answer: "The mark was not there.", p_files: [] }));
  });

  it.each([[0, "Today is the last day."], [1, "1 day left."]])("with %i days to go says so to the others", async (daysLeft, words) => {
    await showCase("bruno", { daysLeft });
    expect(screen.getByRole("status")).toHaveTextContent(`Lena Torres can answer until May 9, 2027. ${words}`);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("shows only that a co-worker answered where the answer is not sent", async () => {
    await showCase("lena", { wholeDepartment: true, people: [{ employee: BRUNO, answeredAt: "2027-05-05T02:00:00Z" }, { employee: LENA, answeredAt: null }] });
    expect(screen.getByRole("heading", { name: "Case about everyone in Operations" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Their answers" })).toHaveTextContent("Bruno Diaz answered on May 5, 2027Lena Torres has not answered yet");
  });

  it("lets the first Final Approver agree, change the level or dismiss, with a reason", async () => {
    approvalService.forRecord.mockResolvedValue(approval("decide"));
    const answer = vi.spyOn(approvalService, "answer").mockResolvedValue({});
    await showCase("first", { status: "deciding", daysLeft: null, people: answered, asked: FIRST, canDecide: true });
    expect(await screen.findByText("Read both sides, then decide.")).toBeInTheDocument();
    expect(screen.getByText("The mark was not there.")).toBeInTheDocument();
    const agree = screen.getByRole("button", { name: "Decide: Major" });
    expect(agree).toBeDisabled();
    expect(screen.getByRole("button", { name: "Dismiss the case" })).toBeDisabled();
    await chooseOption(userEvent.setup(), screen.getByRole("combobox", { name: "Level" }), "Critical");
    expect(await screen.findByText("Changes the level from Major. The other Final Approver has to agree.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Reason/ }), { target: { value: "It was avoidable." } });
    fireEvent.click(screen.getByRole("button", { name: "Decide: Critical" }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith({ type: "negligence_case", recordId: "case-1", step: "decide", answer: "approved", reason: "It was avoidable.", detail: { level: "critical" }, seenState: "waiting" }));
  });

  it("asks the second to agree, or to send it back with a reason", async () => {
    approvalService.forRecord.mockResolvedValue(approval("second"));
    const answer = vi.spyOn(approvalService, "answer").mockResolvedValue({});
    const decision = { level: "critical", reason: "Serious.", at: "2027-05-10T02:00:00Z", by: FIRST, second: null };
    await showCase("second", { status: "confirming", people: answered, decision, asked: SECOND, canDecide: true });
    expect(await screen.findByText("Nadia Cruz decided: Critical. Do you agree?")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "The first decision, not final yet" })).toHaveTextContent("Serious.");
    expect(screen.getByRole("button", { name: "I agree" })).toBeEnabled();
    const back = screen.getByRole("button", { name: "Send it back" });
    expect(back).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: /Reason/ }), { target: { value: "Too harsh." } });
    fireEvent.click(back);
    await waitFor(() => expect(answer).toHaveBeenCalledWith(expect.objectContaining({ step: "second", answer: "returned", reason: "Too harsh.", detail: {} })));
  });

  it("says who it waits for, and what to set when nobody can decide", async () => {
    const { unmount } = await showCase("bruno", { status: "deciding", people: answered, asked: FIRST });
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for Nadia Cruz to decide.");
    unmount();
    await showCase("bruno", { status: "deciding", people: answered, asked: null });
    expect(screen.getByRole("status")).toHaveTextContent("A Super Admin sets both Commission Final Approvers in Settings > Approvers.");
  });

  it("keeps a dismissed and a withdrawn case readable, and says so", async () => {
    const { unmount } = await showCase("lena", { status: "dismissed", people: answered, decision: { level: null, reason: "Not hers.", at: "2027-05-10T02:00:00Z", by: FIRST, second: null } });
    expect(screen.getByRole("status")).toHaveTextContent("Dismissed. It stays on record and changes nothing.");
    expect(screen.getByRole("region", { name: "The decision" })).toHaveTextContent("Not hers.");
    unmount();
    const history = [...oneCase().history, { action: "withdrawn", detail: {}, reason: "Wrong SOR.", at: "2027-05-06T02:00:00Z", by: BRUNO }];
    await showCase("lena", { status: "withdrawn", history });
    expect(screen.getByRole("status")).toHaveTextContent("Withdrawn by the person who filed it.");
    expect(screen.getByRole("region", { name: "Why it was withdrawn" })).toHaveTextContent("Wrong SOR.");
  });

  it("lets whoever filed it withdraw it with a reason", async () => {
    const { calls } = await showCase("bruno", { canWithdraw: true });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw this case" }));
    const question = await screen.findByRole("dialog");
    expect(within(question).getByRole("button", { name: "Withdraw case" })).toBeDisabled();
    fireEvent.change(within(question).getByRole("textbox", { name: "Reason" }), { target: { value: "Wrong SOR." } });
    fireEvent.click(within(question).getByRole("button", { name: "Withdraw case" }));
    await waitFor(() => expect(sent(calls, "commission_withdraw_negligence_case")).toEqual({ p_case_id: "case-1", p_reason: "Wrong SOR." }));
  });
});

describe("the words of a case", () => {
  it("never call anyone guilty, and cover every step of the history", () => {
    const said = Object.values(HISTORY).flatMap((say) => [say({ level: "major", final: true }), say({ level: null, final: true }), say({ level: "critical", final: false })]);
    expect(Object.keys(HISTORY)).toEqual(["filed", "reminded", "answered", "time_over", "decided", "agreed", "sent_back", "withdrawn"]);
    expect(said.join(" ")).not.toMatch(/guilt|fault|undefined/i);
    expect(caseAbout({ wholeDepartment: false, people: [LENA] })).toBe("Lena Torres");
  });
});

describe("where a case is reached from", () => {
  it.each(["FILED", "REMINDER", "NEEDED", "DECIDED", "WITHDRAWN"])("opens from its %s notice", (kind) => {
    const navigate = vi.fn();
    NOTIFICATION_TARGETS[`NEGLIGENCE_CASE_${kind}`].target({ notif: { reference_id: "case-1" }, navigate });
    expect(navigate).toHaveBeenCalledWith("/sors/commission/cases/case-1");
  });

  it("is in the Approval Center for the Final Approvers only, and answered on the case", () => {
    const def = APPROVAL_TYPES.negligence_case;
    expect(def.isApprover({ isCommissionFinalApprover: true })).toBe(true);
    for (const user of [{ isSuperAdmin: true }, { isHr: true }, { isCommissionManagement: true }]) expect(def.isApprover(user)).toBe(false);
    expect(def.oneClick).toEqual([]);
    expect(def.answerElsewhere).toEqual(["decide", "second"]);
    expect(def.openPath("case-1")).toBe("/sors/commission/cases/case-1");
  });
});
