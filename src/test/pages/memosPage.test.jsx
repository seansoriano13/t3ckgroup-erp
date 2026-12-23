import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import toast from "react-hot-toast";
import MemosPage from "@/pages/memos/index";
import { memoFileProblem, memoPictureProblem, memoService } from "@/services/memoService";
import { privateFileService } from "@/services/privateFileService";
import { renderWithProviders, setupUser } from "@/test/support";
import * as pictureEdit from "@/utils/pictureEdit";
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
  signatureService: {
    getSignatureUrl: vi.fn(async (p) => `https://files.test/${p}`),
    downloadSignature: vi.fn(async () => new Blob(["sig"], { type: "image/png" })),
  },
}));

// The pages themselves are drawn in a real browser only; here the document is always readable.
vi.mock("@/components/memos/MemoDocument", async () => {
  const { useEffect } = await import("react");
  return {
    default: function FakeDocument({ name, onStatus }) {
      useEffect(() => {
        if (name !== "broken.pdf") onStatus?.("ready");
        else onStatus?.("error");
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <div>Pages of {name}</div>;
    },
  };
});

/** What the database's memo_signing_list() answers: the signature only for HR and Super Admin. */
function stubSigningList() {
  stubRpc("memo_signing_list", ({ p_memo_id }) => {
    const m = db.rows("memos").find((x) => x.id === p_memo_id);
    const v = db.rows("memo_versions").find((x) => x.memo_id === m.id && x.version === m.current_version);
    const poster = !!(mockUser.current.is_hr || mockUser.current.is_super_admin || mockUser.current.isHr || mockUser.current.isSuperAdmin);
    return db
      .rows("memo_acknowledgements")
      .filter((a) => a.version_id === v.id)
      .map((a) => {
        const e = db.rows("employees").find((x) => x.id === a.employee_id);
        return { id: a.id, employee_id: a.employee_id, name: e.name, department: e.department, signed_at: a.signed_at, signature_path: poster ? a.signature_path : null };
      });
  });
}

const wordFile = (name = "memo.docx") => new File(["words"], name);

function renderPage(entry = "/memos") {
  return renderWithProviders(
    <MemoryRouter initialEntries={[entry]}>
      <MemosPage />
    </MemoryRouter>,
  );
}

/** One Memo with its Version 1, and a "to sign" row for each person given. */
function memo({ number, subject, body = "Please read.", poster, toSign = [], signed = [], audience_all = true, departments = [], extra = {}, file = null, pictures = [] }) {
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
  const v = db.seed("memo_versions", { memo_id: m.id, version: 1, subject, body, pdf_path: file ? `hr/${file}` : null, pdf_name: file, pictures: pictures.map((p) => (typeof p === "string" ? { path: `hr/${p}`, name: p } : p)), created_by: poster.id });
  for (const who of toSign) db.seed("memo_acknowledgements", { memo_id: m.id, version_id: v.id, employee_id: who.id, signed_at: null });
  for (const who of signed)
    db.seed("memo_acknowledgements", { memo_id: m.id, version_id: v.id, employee_id: who.id, signed_at: "2026-12-10T02:30:00Z", signature_path: "ana/sig.png" });
  return m;
}

describe("Memos page", () => {
  let hr;
  let ana;

  beforeEach(() => {
    stubSigningList();
    vi.spyOn(memoService, "documentBlob").mockResolvedValue(new Blob(["x"]));
    vi.spyOn(memoService, "uploadDocument").mockImplementation(async (f) => ({ path: `hr/${f.name}`, name: f.name }));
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
    expect(within(sheet).getAllByText("HR-2026-007").length).toBeGreaterThan(0);
    expect(within(sheet).getAllByRole("heading", { name: "Holiday pay" }).length).toBeGreaterThan(0);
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
    await user.upload(form.querySelector('input[type="file"]'), wordFile("fire-drill.docx"));
    expect(await within(form).findByText("Pages of fire-drill.docx")).toBeInTheDocument();
    await user.click(within(form).getByRole("checkbox", { name: "Sales" }));
    await user.click(within(form).getByRole("button", { name: "Post Memo" }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      p_subject: "Fire drill",
      p_body: "",
      p_audience_all: false,
      p_departments: ["Sales"],
      p_pinned_hours: 48,
      p_pdf_path: "hr/fire-drill.docx",
      p_pdf_name: "fire-drill.docx",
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
    await user.upload(form.querySelector('input[type="file"]'), wordFile());
    await user.click(within(form).getByRole("checkbox", { name: "Everyone" }));
    const hours = within(form).getByLabelText("Pinned for (hours)", { exact: false });
    await user.clear(hours);
    await user.type(hours, "721");
    await user.click(within(form).getByRole("button", { name: "Post Memo" }));

    expect(calls).toHaveLength(0);
  });

  describe("the document", () => {
    it("shows the uploaded file's pages", async () => {
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-030", subject: "Party", body: "", file: "party.pdf", poster: hr });
      renderPage(`/memos?record=${m.id}`);
      expect(await screen.findByText("Pages of party.pdf")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
    });

    it("unlocks Sign only at the end of the document", async () => {
      let reachEnd;
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(cb) {
            reachEnd = () => cb([{ isIntersecting: true }]);
          }
          observe() {}
          disconnect() {}
        },
      );
      ana.signaturePath = "ana/sig.png";
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-031", subject: "Long", body: "", file: "long.pdf", poster: hr, toSign: [ana] });
      renderPage(`/memos?record=${m.id}`);
      await screen.findByText("Pages of long.pdf");
      expect(screen.getByRole("button", { name: "Read to the end to sign" })).toBeDisabled();
      await waitFor(() => expect(reachEnd).toBeTypeOf("function"));
      await act(async () => reachEnd());
      expect(screen.getByRole("button", { name: "Sign" })).toBeEnabled();
      vi.unstubAllGlobals();
    });

    it("lets someone sign a document that cannot be drawn once they download it", async () => {
      URL.createObjectURL = vi.fn(() => "blob:x");
      URL.revokeObjectURL = vi.fn();
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-032", subject: "Broken", body: "", file: "broken.pdf", poster: hr, toSign: [ana] });
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      expect(await screen.findByText(/Download the document to read it/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Read to the end to sign" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Sign" })).toBeEnabled());
      click.mockRestore();
    });

    it("keeps the document when HR edits only the subject", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-033", subject: "Party", body: "", file: "party.pdf", poster: hr });
      const small = [];
      stubRpc("edit_memo_small", (args) => {
        small.push(args);
        return null;
      });
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: /^Edit$/ }));
      const form = (await screen.findAllByRole("dialog")).find((d) => within(d).queryByText("Save as"));
      await user.type(within(form).getByLabelText("Subject", { exact: false }), " 2026");
      await user.click(within(form).getByRole("radio", { name: /Small fix/ }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(small[0]).toMatchObject({ p_subject: "Party 2026", p_body: "", p_pdf_path: "hr/party.pdf", p_pdf_name: "party.pdf" }));
    });

    it("says why an old Word file or another kind of file is refused", () => {
      expect(memoFileProblem(new File(["x"], "memo.doc"))).toMatch(/\.docx or PDF/);
      expect(memoFileProblem(new File(["x"], "memo.png"))).toBe("The file must be Word (.docx) or PDF.");
      expect(memoFileProblem(new File(["x"], "Memo.DOCX"))).toBeNull();
      expect(memoFileProblem(new File(["x"], "memo.pdf"))).toBeNull();
    });
  });

  describe("pictures", () => {
    const picture = (name, type = "image/png") => new File(["x"], name, { type });
    const editForm = async () => (await screen.findAllByRole("dialog")).find((d) => within(d).queryByText("Save as"));
    const rows = (form) => within(within(form).getByRole("region", { name: "Pictures" })).queryAllByRole("listitem");
    const names = (form) => rows(form).map((r) => within(r).getByText(/\.(png|jpg|webp)$/).textContent);
    const pickInto = (user, form, files) =>
      user.upload(within(form).getByRole("region", { name: "Pictures" }).querySelector("input[multiple]"), files);

    beforeEach(() => {
      URL.createObjectURL = vi.fn(() => "blob:picture");
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(privateFileService, "upload").mockImplementation(async (bucket, folder, f) => ({ path: `${folder}/new-${f.name}`, bucket, name: f.name }));
      vi.spyOn(memoService, "pictureLinks").mockImplementation(async (list) => list.map((p) => ({ ...p, url: `https://files.test/${p.path}` })));
    });

    it("posts a Memo made of pictures only, in the order they were added", async () => {
      mockUser.current = hr;
      db.seed("memo_settings", { id: 1, default_pinned_hours: 24 });
      const calls = [];
      stubRpc("post_memo", (args) => (calls.push(args), "memo-new"));
      const user = setupUser();
      renderPage();
      await user.click(await screen.findByRole("button", { name: /New Memo/ }));
      const form = await screen.findByRole("dialog");
      await user.type(within(form).getByLabelText("Subject", { exact: false }), "Party");
      await user.click(within(form).getByRole("checkbox", { name: "Everyone" }));

      // Nothing to read yet: it does not post.
      await user.click(within(form).getByRole("button", { name: "Post Memo" }));
      expect(within(form).getByText("Choose the Memo document or add a picture.")).toBeInTheDocument();
      expect(calls).toHaveLength(0);

      await pickInto(user, form, [picture("one.png"), picture("two.jpg", "image/jpeg")]);
      await user.click(within(form).getByRole("button", { name: "Post Memo" }));
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0]).toMatchObject({
        p_pdf_path: null,
        p_pictures: [
          { path: `${hr.id}/new-one.png`, name: "one.png" },
          { path: `${hr.id}/new-two.jpg`, name: "two.jpg" },
        ],
      });
    });

    it("lets HR add, replace, remove and reorder the pictures of a posted Memo", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-040", subject: "Party", body: "", file: "party.pdf", pictures: ["a.png", "b.png", "c.png"], poster: hr });
      const small = [];
      stubRpc("edit_memo_small", (args) => (small.push(args), null));
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: /^Edit$/ }));
      const form = await editForm();
      expect(names(form)).toEqual(["a.png", "b.png", "c.png"]);

      await user.click(within(form).getByRole("button", { name: "Remove a.png" }));
      await user.upload(rows(form)[1].querySelector('input[type="file"]'), picture("c2.webp", "image/webp"));
      await pickInto(user, form, [picture("d.png")]);
      expect(names(form)).toEqual(["b.png", "c2.webp", "d.png"]);

      await user.click(within(form).getByRole("radio", { name: /Small fix/ }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(small).toHaveLength(1));
      expect(small[0]).toMatchObject({
        p_pdf_path: "hr/party.pdf",
        p_pictures: [
          { path: "hr/b.png", name: "b.png" },
          { path: `${hr.id}/new-c2.webp`, name: "c2.webp" },
          { path: `${hr.id}/new-d.png`, name: "d.png" },
        ],
      });
    });

    it("can take the document away once there are pictures, but never leaves a Memo with nothing to read", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-041", subject: "Party", body: "", file: "party.pdf", pictures: ["a.png"], poster: hr });
      const fresh = [];
      stubRpc("post_memo_version", (args) => (fresh.push(args), 2));
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: /^Edit$/ }));
      const form = await editForm();
      await user.click(within(form).getByRole("radio", { name: /New version/ }));
      await user.click(within(form).getByRole("button", { name: "Remove party.pdf" }));
      await user.click(within(form).getByRole("button", { name: "Remove a.png" }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      expect(within(form).getByText("Choose the Memo document or add a picture.")).toBeInTheDocument();
      expect(fresh).toHaveLength(0);

      await pickInto(user, form, [picture("b.png")]);
      await user.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(fresh).toHaveLength(1));
      expect(fresh[0]).toMatchObject({ p_pdf_path: null, p_pictures: [{ path: `${hr.id}/new-b.png`, name: "b.png" }] });
    });

    it("stops a save while a picture cannot be opened", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-042", subject: "Party", body: "", pictures: ["a.png"], poster: hr });
      const small = [];
      stubRpc("edit_memo_small", (args) => (small.push(args), null));
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: /^Edit$/ }));
      const form = await editForm();
      await pickInto(user, form, [picture("bad.png")]);
      fireEvent.error(rows(form)[1].querySelector("img"));
      expect(within(form).getByText(/could not be opened. Replace or remove it/)).toBeInTheDocument();
      await user.click(within(form).getByRole("radio", { name: /Small fix/ }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      expect(small).toHaveLength(0);
      await user.click(within(form).getByRole("button", { name: "Remove bad.png" }));
      await user.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(small[0]?.p_pictures).toEqual([{ path: "hr/a.png", name: "a.png" }]));
    });

    it("shows the pictures in order to a reader, who can sign only once every one has loaded", async () => {
      ana.signaturePath = "ana/sig.png";
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-043", subject: "Posters", body: "", pictures: ["a.png", "b.png"], poster: hr, toSign: [ana] });
      renderPage(`/memos?record=${m.id}`);
      const first = await screen.findByAltText("Picture 1 of 2: a.png");
      const second = screen.getByAltText("Picture 2 of 2: b.png");
      expect(first).toHaveAttribute("src", "https://files.test/hr/a.png");
      expect(screen.queryByRole("button", { name: /^Edit$/ })).not.toBeInTheDocument();

      fireEvent.load(first);
      expect(screen.getByRole("button", { name: "Read to the end to sign" })).toBeDisabled();
      fireEvent.load(second);
      await waitFor(() => expect(screen.getByRole("button", { name: "Sign" })).toBeEnabled());
    });

    it("offers Retry when a picture does not load, and keeps Sign locked", async () => {
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-044", subject: "Posters", body: "", pictures: ["a.png"], poster: hr, toSign: [ana] });
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      fireEvent.error(await screen.findByAltText("Picture 1 of 1: a.png"));
      expect(await screen.findByText("The pictures could not be loaded.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Read to the end to sign" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Retry" }));
      fireEvent.load(await screen.findByAltText("Picture 1 of 1: a.png"));
      await waitFor(() => expect(screen.getByRole("button", { name: "Sign" })).toBeEnabled());
    });

    describe("cropping and turning", () => {
      const TURNED = { rotate: 90, flipH: false, flipV: false, crop: { x: 0, y: 0, w: 1, h: 1 } };
      const stored = { path: "hr/cut.png", name: "a.png", source: "hr/a.png", edit: TURNED };
      const openEditor = async (user, form, name) => {
        await user.click(within(form).getByRole("button", { name: `Crop or rotate ${name}` }));
        const editor = await screen.findByRole("dialog", { name: `Edit ${name}` });
        const img = within(editor).getByAltText(name);
        Object.defineProperty(img, "naturalWidth", { value: 400 });
        Object.defineProperty(img, "naturalHeight", { value: 300 });
        fireEvent.load(img);
        return editor;
      };
      const openEdit = async (user, m) => {
        renderPage(`/memos?record=${m.id}`);
        await user.click(await screen.findByRole("button", { name: /^Edit$/ }));
        return editForm();
      };
      const save = async (user, form, kind = /Small fix/) => {
        await user.click(within(form).getByRole("radio", { name: kind }));
        await user.click(within(form).getByRole("button", { name: "Save" }));
      };
      let calls;

      beforeEach(() => {
        mockUser.current = hr;
        calls = [];
        stubRpc("edit_memo_small", (args) => (calls.push(args), null));
        vi.spyOn(pictureEdit, "renderPictureEdit").mockImplementation(async (_image, _edit, { name }) => new File(["cut"], name, { type: "image/png" }));
      });

      it("edits a picture uploaded before this existed, and keeps it as the original", async () => {
        const m = memo({ number: "HR-2026-050", subject: "Party", body: "", pictures: ["a.png"], poster: hr });
        const user = setupUser();
        const form = await openEdit(user, m);
        const editor = await openEditor(user, form, "a.png");
        await user.click(within(editor).getByRole("button", { name: "Rotate right" }));
        await user.click(within(editor).getByRole("button", { name: "Apply" }));
        await save(user, form);
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0].p_pictures).toEqual([{ path: `${hr.id}/new-a.png`, name: "a.png", source: "hr/a.png", edit: TURNED }]);
        expect(memoService.documentBlob).toHaveBeenCalledWith("hr/a.png");
      });

      it("uploads the untouched original at full size next to an edited new picture", async () => {
        const m = memo({ number: "HR-2026-051", subject: "Party", body: "", pictures: ["a.png"], poster: hr });
        const user = setupUser();
        const form = await openEdit(user, m);
        const file = picture("b.png");
        await pickInto(user, form, [file]);
        const editor = await openEditor(user, form, "b.png");
        await user.click(within(editor).getByRole("button", { name: "Square" }));
        await user.click(within(editor).getByRole("button", { name: "Flip side to side" }));
        await user.click(within(editor).getByRole("button", { name: "Apply" }));
        await save(user, form);
        await waitFor(() => expect(calls).toHaveLength(1));
        const [kept, edited] = calls[0].p_pictures;
        expect(kept).toEqual({ path: "hr/a.png", name: "a.png" });
        expect(edited).toMatchObject({ name: "b.png", source: `${hr.id}/new-b.png`, edit: { rotate: 0, flipH: true, flipV: false } });
        expect(edited.edit.crop).toEqual({ x: 0.125, y: 0, w: 0.75, h: 1 });
        expect(privateFileService.upload).toHaveBeenCalledWith("memo-pdfs", hr.id, file, { keepSize: true });
      });

      it("opens an edited picture from its original and can go back to it", async () => {
        const m = memo({ number: "HR-2026-052", subject: "Party", body: "", pictures: [stored], poster: hr });
        const user = setupUser();
        const form = await openEdit(user, m);
        const editor = await openEditor(user, form, "a.png");
        expect(memoService.documentBlob).toHaveBeenCalledWith("hr/a.png");
        await user.click(within(editor).getByRole("button", { name: "Reset to original" }));
        await user.click(within(editor).getByRole("button", { name: "Apply" }));
        await save(user, form);
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0].p_pictures).toEqual([{ path: "hr/a.png", name: "a.png" }]);
        expect(pictureEdit.renderPictureEdit).not.toHaveBeenCalled();
      });

      it("sends an edited picture back unchanged when only something else is edited", async () => {
        const m = memo({ number: "HR-2026-053", subject: "Party", body: "", pictures: [stored], poster: hr });
        const user = setupUser();
        const form = await openEdit(user, m);
        await user.type(within(form).getByLabelText("Subject", { exact: false }), " 2026");
        await save(user, form);
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0].p_pictures).toEqual([stored]);
        expect(privateFileService.upload).not.toHaveBeenCalled();
      });

      it("changes nothing when the editor is closed without Apply", async () => {
        const m = memo({ number: "HR-2026-054", subject: "Party", body: "", pictures: ["a.png"], poster: hr });
        const user = setupUser();
        const form = await openEdit(user, m);
        const editor = await openEditor(user, form, "a.png");
        await user.click(within(editor).getByRole("button", { name: "Rotate left" }));
        await user.click(within(editor).getByRole("button", { name: "Cancel" }));
        await save(user, form);
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0].p_pictures).toEqual([{ path: "hr/a.png", name: "a.png" }]);
      });
    });

    it("says why a picture is refused", () => {
      expect(memoPictureProblem(picture("a.heic", "image/heic"))).toBe("a.heic cannot be used. Pictures must be JPG, PNG or WebP.");
      expect(memoPictureProblem(picture("a.PNG", ""))).toBeNull();
      expect(memoPictureProblem(picture("a.webp", "image/webp"))).toBeNull();
    });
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
      await user.click(await within(sheet).findByRole("button", { name: "Sign" }));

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
      expect(await within(sheet2).findByText(/^Signed Dec/)).toBeInTheDocument();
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
      await user.click(await within(sheet).findByRole("button", { name: "Sign" }));
      expect(calls).toHaveLength(0);

      await user.click(await screen.findByRole("button", { name: "Save signature" }));
      await waitFor(() => expect(calls).toEqual([{ p_memo_id: m.id }]));
      expect(mockUpdatePrefs).toHaveBeenCalledWith({ signaturePath: "me/new.png" });
    });
  });

  describe("signing list", () => {
    it("shows HR the count, who signed and who has not, and the reminder", async () => {
      mockUser.current = hr;
      const ben = makeEmployee({ name: "Ben Cruz", department: "Sales" });
      const m = memo({ number: "HR-2026-020", subject: "Dress code", poster: hr, signed: [ana], toSign: [ben] });

      renderPage(`/memos?record=${m.id}`);

      expect(await screen.findByText("1 of 2 signed")).toBeInTheDocument();
      expect(screen.getByText("Ana Reyes")).toBeInTheDocument();
      expect(screen.getByText("Ben Cruz")).toBeInTheDocument();
      expect(screen.getByText("Nobody has been reminded yet.")).toBeInTheDocument();
    });

    it("shows everyone who has signed and who has not, without HR's buttons", async () => {
      mockUser.current = ana;
      const ben = makeEmployee({ name: "Ben Cruz", department: "Sales" });
      const m = memo({ number: "HR-2026-021", subject: "Dress code", poster: hr, toSign: [ana], signed: [ben] });
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      const list = await screen.findByRole("region", { name: "Signatures" });
      expect(await within(list).findByText("1 of 2 signed")).toBeInTheDocument();
      expect(within(list).getByText("Ana Reyes")).toBeInTheDocument();
      expect(within(list).getByText("Ben Cruz")).toBeInTheDocument();
      expect(within(list).queryByText("Signature")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Remind all/ })).not.toBeInTheDocument();

      await user.click(within(list).getByRole("tab", { name: "Not yet (1)" }));
      expect(within(list).queryByText("Ben Cruz")).not.toBeInTheDocument();
      expect(within(list).getByText("Ana Reyes")).toBeInTheDocument();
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

  describe("printing", () => {
    function openWindow() {
      const win = { document: { open: vi.fn(), write: vi.fn(), close: vi.fn(), images: [], querySelectorAll: () => [] }, print: vi.fn(), close: vi.fn() };
      vi.spyOn(window, "open").mockReturnValue(win);
      return win;
    }

    it("lets HR print the Memo with who signed and who has not", async () => {
      mockUser.current = hr;
      const ben = makeEmployee({ name: "Ben Cruz", department: "Sales" });
      const m = memo({ number: "HR-2026-041", subject: "Dress code", poster: hr, signed: [ana], toSign: [ben] });
      const win = openWindow();
      const user = setupUser();

      renderPage(`/memos?record=${m.id}`);
      await user.click(await screen.findByRole("button", { name: "Print" }));

      await waitFor(() => expect(win.print).toHaveBeenCalled(), { timeout: 3000 });
      const html = win.document.write.mock.calls.at(-1)[0];
      expect(html).toContain("HR-2026-041");
      expect(html.indexOf("Ana Reyes")).toBeLessThan(html.indexOf("Ben Cruz"));
      expect(await screen.findByRole("button", { name: "Print" })).toBeEnabled();
    });

    it("closes the window and says why when the Memo cannot be read", async () => {
      mockUser.current = hr;
      const m = memo({ number: "HR-2026-042", subject: "Dress code", poster: hr, toSign: [ana] });
      const win = openWindow();
      const user = setupUser();
      renderPage(`/memos?record=${m.id}`);
      const button = await screen.findByRole("button", { name: "Print" });
      const list = vi.spyOn(memoService, "signingList").mockRejectedValue(new Error("No connection."));

      await user.click(button);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("No connection."));
      expect(win.close).toHaveBeenCalled();
      expect(win.print).not.toHaveBeenCalled();
      list.mockRestore();
    });

    it("has no Print for anyone else", async () => {
      mockUser.current = ana;
      const m = memo({ number: "HR-2026-043", subject: "Dress code", poster: hr, toSign: [ana] });
      renderPage(`/memos?record=${m.id}`);
      await screen.findByRole("region", { name: "Signatures" });
      expect(screen.queryByRole("button", { name: "Print" })).not.toBeInTheDocument();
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
