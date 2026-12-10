import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import MemosPage from "@/pages/memos/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee, makeHrEmployee } from "@/test/factories";
import { db } from "@/test/db/store";
import { stubRpc } from "@/test/msw/server";

const mockUser = vi.hoisted(() => ({ current: null }));
const mockUpdatePrefs = vi.hoisted(() => vi.fn());

vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser.current, isAuthLoading: false, updateUserPreferences: mockUpdatePrefs }),
}));
vi.mock("@/components/profile/SignatureCaptureModal", () => ({
  default: ({ isOpen, onSuccess }) =>
    isOpen ? (
      <div role="dialog" aria-label="Signature window">
        <button onClick={() => onSuccess({ signature_path: "me/new.png" })}>Save signature</button>
      </div>
    ) : null,
}));
vi.mock("@/services/signatureService", () => ({
  signatureService: { getSignatureUrl: vi.fn(async (p) => `https://files.test/${p}`) },
}));

function renderPage(entry = "/memos") {
  return renderWithProviders(
    <MemoryRouter initialEntries={[entry]}>
      <MemosPage />
    </MemoryRouter>,
  );
}

/** One Memo with its Version 1, and a "to sign" row for each person given. */
function memo({ number, subject, body = "Please read.", poster, toSign = [], signed = [], audience_all = true, departments = [], extra = {} }) {
  const m = db.seed("memos", {
    number,
    audience_all,
    audience_departments: departments,
    pinned_hours: 24,
    pinned_until: new Date(Date.now() + 86400000).toISOString(),
    current_version: 1,
    posted_by: poster.id,
    posted_at: new Date().toISOString(),
    ...extra,
  });
  const v = db.seed("memo_versions", { memo_id: m.id, version: 1, subject, body, created_by: poster.id });
  for (const who of toSign) db.seed("memo_acknowledgements", { memo_id: m.id, version_id: v.id, employee_id: who.id, signed_at: null });
  for (const who of signed)
    db.seed("memo_acknowledgements", { memo_id: m.id, version_id: v.id, employee_id: who.id, signed_at: "2026-12-10T02:30:00Z", signature_path: "ana/sig.png" });
  return m;
}

describe("Memos page", () => {
  let hr;
  let ana;

  beforeEach(() => {
    hr = makeHrEmployee({ name: "Hanna HR" });
    ana = makeEmployee({ name: "Ana Reyes", department: "Sales" });
  });

  it("lists the Memos newest first and marks the ones to sign", async () => {
    mockUser.current = ana;
    memo({ number: "HR-2026-001", subject: "Office closed Friday", poster: hr, toSign: [ana] });
    memo({ number: "HR-2026-002", subject: "New parking rules", poster: hr });

    renderPage();

    expect(await screen.findByText("Office closed Friday")).toBeInTheDocument();
    expect(screen.getByText("New parking rules")).toBeInTheDocument();
    expect(screen.getByText("HR-2026-001")).toBeInTheDocument();
    expect(screen.getAllByText("To sign")).toHaveLength(2); // the filter label and the one badge
  });

  it("filters to the Memos still to sign", async () => {
    mockUser.current = ana;
    memo({ number: "HR-2026-001", subject: "Office closed Friday", poster: hr, toSign: [ana] });
    memo({ number: "HR-2026-002", subject: "New parking rules", poster: hr });
    const user = setupUser();

    renderPage();
    await screen.findByText("New parking rules");
    await user.click(screen.getByRole("switch", { name: "To sign" }));

    expect(screen.queryByText("New parking rules")).not.toBeInTheDocument();
    expect(screen.getByText("Office closed Friday")).toBeInTheDocument();
  });

  it("opens a Memo with its number, subject, text and who posted it", async () => {
    mockUser.current = ana;
    const m = memo({ number: "HR-2026-007", subject: "Holiday pay", body: "Double pay on Dec 25.", poster: hr });

    renderPage(`/memos?record=${m.id}`);

    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("HR-2026-007")).toBeInTheDocument();
    expect(within(sheet).getByText("Holiday pay")).toBeInTheDocument();
    expect(within(sheet).getByText("Double pay on Dec 25.")).toBeInTheDocument();
    expect(within(sheet).getAllByText(/Hanna HR/).length).toBeGreaterThan(0);
  });

  it("shows New Memo to HR but not to anyone else", async () => {
    mockUser.current = ana;
    const { unmount } = renderPage();
    await screen.findByText("No Memos yet");
    expect(screen.queryByRole("button", { name: /New Memo/ })).not.toBeInTheDocument();
    unmount();

    mockUser.current = hr;
    renderPage();
    expect(await screen.findByRole("button", { name: /New Memo/ })).toBeInTheDocument();
  });

  it("posts a Memo from the form, with the default pinned hours filled in and a red asterisk on each required field", async () => {
    mockUser.current = hr;
    makeEmployee({ department: "Sales" });
    makeEmployee({ department: " sales " });
    makeEmployee({ department: "Accounting" });
    makeEmployee({ department: "Gone", is_deleted: true });
    db.seed("memo_settings", { id: 1, default_pinned_hours: 48 });
    const calls = [];
    stubRpc("post_memo", (args) => {
      calls.push(args);
      return "memo-new";
    });
    const user = setupUser();

    renderPage();
    await user.click(await screen.findByRole("button", { name: /New Memo/ }));
    const form = await screen.findByRole("dialog");

    expect(await within(form).findByLabelText("Pinned for (hours)", { exact: false })).toHaveValue(48);
    expect(form.querySelectorAll('[aria-hidden="true"].text-red-11').length).toBeGreaterThanOrEqual(4);
    expect(await within(form).findByText("Accounting")).toBeInTheDocument();
    expect(within(form).getAllByText("Sales")).toHaveLength(1); // one spelling per department
    expect(within(form).queryByText("Gone")).not.toBeInTheDocument();

    // Required fields stop the post.
    await user.click(within(form).getByRole("button", { name: "Post Memo" }));
    expect(calls).toHaveLength(0);

    await user.type(within(form).getByLabelText("Subject", { exact: false }), "Fire drill");
    await user.type(within(form).getByLabelText("Memo text", { exact: false }), "Tomorrow at 10.");
    await user.click(within(form).getByRole("checkbox", { name: "Sales" }));
    await user.click(within(form).getByRole("button", { name: "Post Memo" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      p_subject: "Fire drill",
      p_body: "Tomorrow at 10.",
      p_audience_all: false,
      p_departments: ["Sales"],
      p_pinned_hours: 48,
      p_pdf_path: null,
    });
  });

  it("refuses pinned hours outside 1 to 720", async () => {
    mockUser.current = hr;
    const calls = [];
    stubRpc("post_memo", (args) => {
      calls.push(args);
      return "x";
    });
    const user = setupUser();

    renderPage();
    await user.click(await screen.findByRole("button", { name: /New Memo/ }));
    const form = await screen.findByRole("dialog");
    await user.type(within(form).getByLabelText("Subject", { exact: false }), "S");
    await user.type(within(form).getByLabelText("Memo text", { exact: false }), "T");
    await user.click(within(form).getByRole("checkbox", { name: "Everyone" }));
    const hours = within(form).getByLabelText("Pinned for (hours)", { exact: false });
    await user.clear(hours);
    await user.type(hours, "721");
    await user.click(within(form).getByRole("button", { name: "Post Memo" }));

    expect(calls).toHaveLength(0);
  });

  describe("signing", () => {
    it("shows Sign only to someone who still has to sign, and signs with the saved signature", async () => {
      ana.signaturePath = "ana/sig.png";
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-010", subject: "Dress code", poster: hr, toSign: [ana] });
      const calls = [];
      stubRpc("sign_memo", (args) => {
        calls.push(args);
        return {};
      });
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      const sheet = await screen.findByRole("dialog");
      await user.click(within(sheet).getByRole("button", { name: /Sign/ }));

      await waitFor(() => expect(calls).toEqual([{ p_memo_id: m.id }]));
    });

    it("has no Sign button for someone not on the list or who already signed", async () => {
      mockUser.current = ana;
      const open = memo({ number: "HR-2026-011", subject: "Not for me", poster: hr });
      const { unmount } = renderPage(`/memos?record=${open.id}`);
      const sheet = await screen.findByRole("dialog");
      expect(within(sheet).queryByRole("button", { name: /^Sign$/ })).not.toBeInTheDocument();
      unmount();

      const signed = memo({ number: "HR-2026-012", subject: "Done already", poster: hr, signed: [ana] });
      renderPage(`/memos?record=${signed.id}`);
      const sheet2 = await screen.findByRole("dialog");
      expect(within(sheet2).queryByRole("button", { name: /^Sign$/ })).not.toBeInTheDocument();
      expect(await within(sheet2).findByText(/^Signed /)).toBeInTheDocument();
      expect(await within(sheet2).findByAltText("Your signature")).toHaveAttribute("src", "https://files.test/ana/sig.png");
    });

    it("opens the signature window when none is saved, and signs once it is saved", async () => {
      ana.signaturePath = null;
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-013", subject: "Safety", poster: hr, toSign: [ana] });
      const calls = [];
      stubRpc("sign_memo", (args) => {
        calls.push(args);
        return {};
      });
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      const sheet = await screen.findByRole("dialog");
      await user.click(within(sheet).getByRole("button", { name: /Sign/ }));
      expect(calls).toHaveLength(0);

      await user.click(await screen.findByRole("button", { name: "Save signature" }));
      await waitFor(() => expect(calls).toEqual([{ p_memo_id: m.id }]));
      expect(mockUpdatePrefs).toHaveBeenCalledWith({ signaturePath: "me/new.png" });
    });
  });

  describe("signing list (HR and Super Admin)", () => {
    it("shows counts, who signed and who has not, leaving out deleted employees who have not signed", async () => {
      mockUser.current = hr;
      const ben = makeEmployee({ name: "Ben Cruz", department: "Sales" });
      const gone = makeEmployee({ name: "Gone Person", department: "Sales", is_deleted: true });
      const m = memo({ number: "HR-2026-020", subject: "Dress code", poster: hr, signed: [ana], toSign: [ben, gone] });

      renderPage(`/memos?record=${m.id}`);

      expect(await screen.findByText("1 signed")).toBeInTheDocument();
      expect(screen.getByText(/1 not signed · 2 asked/)).toBeInTheDocument();
      expect(screen.getByText("Ana Reyes")).toBeInTheDocument();
      expect(screen.getByText("Ben Cruz")).toBeInTheDocument();
      expect(screen.queryByText("Gone Person")).not.toBeInTheDocument();
      expect(screen.getByText("Nobody has been reminded yet.")).toBeInTheDocument();
    });

    it("does not show the list to someone who is not HR", async () => {
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-021", subject: "Dress code", poster: hr, toSign: [ana] });
      renderPage(`/memos?record=${m.id}`);
      await screen.findByRole("dialog");
      expect(screen.queryByText("Signing list")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Remind all/ })).not.toBeInTheDocument();
    });

    it("sends Remind all and shows when it was last used and by whom", async () => {
      mockUser.current = hr;
      const ben = makeEmployee({ name: "Ben Cruz", department: "Sales" });
      const m = memo({ number: "HR-2026-022", subject: "Dress code", poster: hr, toSign: [ben], extra: { last_reminded_at: "2026-12-10T02:30:00Z", last_reminded_by: hr.id } });
      const calls = [];
      stubRpc("remind_memo", (args) => {
        calls.push(args);
        return { sent: 1, reminded_at: new Date().toISOString() };
      });
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      expect(await screen.findByText(/Last reminded .* by Hanna HR/)).toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: /Remind all/ }));
      await waitFor(() => expect(calls).toEqual([{ p_memo_id: m.id }]));
    });

    it("exports the list as a CSV file", async () => {
      mockUser.current = hr;
      const ben = makeEmployee({ name: "Ben Cruz", department: "Sales" });
      const m = memo({ number: "HR-2026-023", subject: "Dress code", poster: hr, signed: [ana], toSign: [ben] });
      let blob;
      URL.createObjectURL = vi.fn((b) => ((blob = b), "blob:x"));
      URL.revokeObjectURL = vi.fn();
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      await screen.findByText("Ben Cruz");
      await user.click(screen.getByRole("button", { name: /Export/ }));

      expect(click).toHaveBeenCalled();
      const text = await blob.text();
      expect(text).toContain('"Memo number","Subject","Version","Name","Department","Status","Signed at (Manila)"');
      expect(text).toContain('"HR-2026-023","Dress code","1","Ben Cruz","Sales","Not signed",""');
      expect(text).toContain('"Ana Reyes","Sales","Signed","2026-12-10 10:30"');
      click.mockRestore();
    });
  });

  describe("editing (#1586)", () => {
    it("asks Small fix or New version before saving, and sends the one picked", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-020", subject: "Old subject", body: "Old text.", poster: hr });
      const small = [];
      const fresh = [];
      stubRpc("edit_memo_small", (args) => {
        small.push(args);
        return null;
      });
      stubRpc("post_memo_version", (args) => {
        fresh.push(args);
        return 2;
      });
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: /Edit/ }));
      const form = (await screen.findAllByRole("dialog")).find((d) => within(d).queryByText("Save as"));
      const subject = within(form).getByLabelText("Subject", { exact: false });
      await user.clear(subject);
      await user.type(subject, "New subject");

      // No choice yet: nothing is sent.
      await user.click(within(form).getByRole("button", { name: "Save" }));
      expect(small).toHaveLength(0);
      expect(fresh).toHaveLength(0);
      expect(within(form).getByText("Pick Small fix or New version.")).toBeInTheDocument();

      await user.click(within(form).getByRole("radio", { name: /Small fix/ }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(small).toHaveLength(1));
      expect(small[0]).toMatchObject({ p_memo_id: m.id, p_subject: "New subject", p_body: "Old text.", p_pinned_hours: 24 });
      expect(fresh).toHaveLength(0);
    });

    it("sends a New version when that is picked", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-021", subject: "Rules", poster: hr });
      const fresh = [];
      stubRpc("post_memo_version", (args) => {
        fresh.push(args);
        return 2;
      });
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: /Edit/ }));
      const form = (await screen.findAllByRole("dialog")).find((d) => within(d).queryByText("Save as"));
      await user.click(within(form).getByRole("radio", { name: /New version/ }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(fresh).toHaveLength(1));
      expect(fresh[0]).toMatchObject({ p_memo_id: m.id, p_subject: "Rules" });
    });

    it("hides Edit from people who are not HR", async () => {
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-022", subject: "Hello", poster: hr });
      renderPage(`/memos?record=${m.id}`);
      const sheet = await screen.findByRole("dialog");
      expect(within(sheet).queryByRole("button", { name: /Edit/ })).not.toBeInTheDocument();
    });

    it("shows Edited with the date, and tells someone who signed an older Version that the new one needs them", async () => {
      mockUser.current = ana;
      const m = db.seed("memos", {
        number: "HR-2026-023",
        audience_all: true,
        audience_departments: [],
        pinned_hours: 24,
        pinned_until: new Date(Date.now() + 86400000).toISOString(),
        current_version: 2,
        edited_at: "2026-12-11T01:00:00Z",
        posted_by: hr.id,
        posted_at: new Date().toISOString(),
      });
      const v1 = db.seed("memo_versions", { memo_id: m.id, version: 1, subject: "Policy", body: "First.", created_by: hr.id });
      const v2 = db.seed("memo_versions", { memo_id: m.id, version: 2, subject: "Policy v2", body: "Changed.", created_by: hr.id });
      db.seed("memo_acknowledgements", { memo_id: m.id, version_id: v1.id, employee_id: ana.id, signed_at: "2026-12-10T02:30:00Z", signature_path: "ana/sig.png" });
      db.seed("memo_acknowledgements", { memo_id: m.id, version_id: v2.id, employee_id: ana.id, signed_at: null });

      renderPage(`/memos?record=${m.id}`);
      const sheet = await screen.findByRole("dialog");
      expect(await within(sheet).findByText(/You signed Version 1\. Version 2 needs your signature\./)).toBeInTheDocument();
      expect(within(sheet).getByText("Edited")).toBeInTheDocument();
    });
  });
});
