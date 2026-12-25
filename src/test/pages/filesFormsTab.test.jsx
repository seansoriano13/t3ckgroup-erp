import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import FilesPage from "@/pages/files/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc, seedStorageObject } from "@/test/msw/server";
import { insertRow } from "@/test/db/store";
import { supabase } from "@/lib/supabase";

const auth = vi.hoisted(() => ({ user: { id: "e1" } }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: auth.user, isAuthLoading: false }),
}));

const EMPLOYEE = "00000000-0000-4000-8000-0000000000e1";

const seedForm = (over) =>
  insertRow("company_forms", { name: "Leave Request", code: "TG-11", revision: null, department: "Human resources", ...over });

const renderPage = (path = "/files?tab=forms") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[path]}>
      <FilesPage />
    </MemoryRouter>,
  );

const asHr = () => {
  auth.user = { id: EMPLOYEE, accessRights: { hr: "full" } };
};

/** Records the calls a database function got. */
const calls = (name) => {
  const seen = [];
  stubRpc(name, (args) => {
    seen.push(args);
    return null;
  });
  return seen;
};

const rowOf = async (name) => (await screen.findByText(name)).closest("tr");

beforeEach(() => {
  auth.user = { id: EMPLOYEE };
});
afterEach(() => vi.restoreAllMocks());

describe("Files page, Forms tab", () => {
  it("opens on the Files list and switches to the forms", async () => {
    stubRpc("file_library", () => []);
    seedForm();
    renderPage("/files");
    expect(await screen.findByText("No files yet")).toBeInTheDocument();
    await setupUser().click(screen.getByRole("tab", { name: /^Forms/ }));
    expect(await screen.findByText("Leave Request")).toBeInTheDocument();
  });

  it("lists each form with its code, revision and department, saying what is not set, and leaves retired ones out", async () => {
    seedForm();
    seedForm({ name: "Old Form", retired_at: "2026-12-01T00:00:00Z" });
    renderPage();
    const row = await rowOf("Leave Request");
    expect(within(row).getByText("TG-11")).toBeInTheDocument();
    expect(within(row).getByText("Human resources")).toBeInTheDocument();
    // Revision and file.
    expect(within(row).getAllByText("Not set")).toHaveLength(2);
    expect(screen.queryByText("Old Form")).not.toBeInTheDocument();
  });

  it("searches by name or code", async () => {
    seedForm();
    seedForm({ name: "Transmittal Form", code: "TG03", department: "Purchasing" });
    renderPage();
    await screen.findByText("Leave Request");
    await setupUser().type(screen.getByLabelText("Search forms"), "tg03");
    expect(screen.queryByText("Leave Request")).not.toBeInTheDocument();
    expect(screen.getByText("Transmittal Form")).toBeInTheDocument();
  });

  it("lets any employee download the blank file and offers them no way to change the list", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    seedStorageObject("company-forms", "hr/leave.pdf", { bytes: new ArrayBuffer(4), contentType: "application/pdf" });
    seedForm({ file_path: "hr/leave.pdf", file_name: "leave.pdf" });
    renderPage();
    const user = setupUser();
    await user.click(await screen.findByRole("button", { name: "Download Leave Request" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(expect.stringContaining("company-forms/hr/leave.pdf"), "_blank", "noopener,noreferrer"));
    expect(screen.queryByRole("button", { name: /Add form/ })).not.toBeInTheDocument();
    await user.click(screen.getByText("Leave Request"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("HR adds a form", async () => {
    asHr();
    const seen = calls("add_company_form");
    renderPage();
    const user = setupUser();
    await user.click(await screen.findByRole("button", { name: /Add form/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name/), "Gate Pass");
    await user.type(within(dialog).getByLabelText(/^Code/), "TG-20");
    await user.click(within(dialog).getByRole("button", { name: "Add form" }));
    await waitFor(() =>
      expect(seen).toEqual([
        { p_name: "Gate Pass", p_code: "TG-20", p_revision: null, p_department: null, p_file_path: null, p_file_name: null },
      ]),
    );
  });

  it("HR changes a form's details", async () => {
    asHr();
    const seen = calls("edit_company_form");
    const form = seedForm();
    renderPage();
    const user = setupUser();
    await user.click(await screen.findByText("Leave Request"));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Revision$/), "3");
    await user.click(within(dialog).getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(seen).toEqual([{ p_form_id: form.id, p_name: "Leave Request", p_code: "TG-11", p_revision: "3", p_department: "Human resources" }]),
    );
  });

  it("HR puts up a new revision with its file", async () => {
    asHr();
    const seen = calls("new_company_form_revision");
    const form = seedForm();
    renderPage();
    const user = setupUser();
    await user.click(await screen.findByText("Leave Request"));
    const dialog = await screen.findByRole("dialog");
    await user.upload(document.querySelector('input[type="file"]'), new File(["%PDF"], "leave v2.pdf", { type: "application/pdf" }));
    await user.type(within(dialog).getByLabelText("New revision number"), "2");
    await user.click(within(dialog).getByRole("button", { name: "Put up new revision" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toMatchObject({ p_form_id: form.id, p_revision: "2", p_file_name: "leave v2.pdf" });
    expect(seen[0].p_file_path).toMatch(new RegExp(`^${EMPLOYEE}/.+-leave_v2\\.pdf$`));
  });

  it("HR sees earlier revisions and the history, and retires a form after being asked", async () => {
    asHr();
    const seen = calls("retire_company_form");
    const form = seedForm();
    insertRow("company_form_revisions", { form_id: form.id, revision: "1", file_path: "hr/one.pdf", file_name: "one.pdf", used_until: "2026-12-02T01:00:00Z" });
    insertRow("company_form_events", { form_id: form.id, action: "ADDED", line: "added the form “Leave Request”." });
    renderPage();
    const user = setupUser();
    await user.click(await screen.findByText("Leave Request"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: "Download one.pdf" })).toBeInTheDocument();
    expect(await within(dialog).findByText(/added the form “Leave Request”\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Retire form" }));
    const confirm = await screen.findByRole("dialog", { name: /Retire/ });
    expect(seen).toHaveLength(0);
    await user.click(within(confirm).getByRole("button", { name: "Retire" }));
    await waitFor(() => expect(seen).toEqual([{ p_form_id: form.id }]));
  });

  it("cannot retire a form the app prints, and says why on hover only (#1843)", async () => {
    asHr();
    const user = setupUser();
    seedForm({ print_key: "leave" });
    renderPage();
    await user.click(await screen.findByText("Leave Request"));
    const retire = await screen.findByRole("button", { name: "Retire form" });
    expect(retire).toBeDisabled();
    const why = "The app prints this form, so it cannot be retired.";
    expect(screen.queryByText(why)).not.toBeInTheDocument();
    await user.hover(retire.parentElement);
    expect(await screen.findByText(why)).toBeInTheDocument();
  });

  const retiredSwitch = () => screen.queryByRole("switch", { name: "Show retired" });
  const seedRetired = () => seedForm({ name: "Old Form", file_path: "hr/old.pdf", file_name: "old.pdf", retired_at: "2026-12-01T00:00:00Z" });

  it("HR shows retired forms on asking and opens one read-only, with its revisions, files and history", async () => {
    asHr();
    const form = seedRetired();
    insertRow("company_form_revisions", { form_id: form.id, revision: "1", file_path: "hr/one.pdf", file_name: "one.pdf", used_until: "2026-11-02T01:00:00Z" });
    insertRow("company_form_events", { form_id: form.id, action: "RETIRED", line: "retired the form “Old Form”." });
    seedForm();
    renderPage();
    const user = setupUser();
    await screen.findByText("Leave Request");
    expect(retiredSwitch()).not.toBeChecked();
    expect(screen.queryByText("Old Form")).not.toBeInTheDocument();
    await user.click(retiredSwitch());
    const row = await rowOf("Old Form");
    expect(within(row).getByText("Retired")).toBeInTheDocument();
    await user.click(screen.getByText("Old Form"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: "Download old.pdf" })).toBeInTheDocument();
    expect(await within(dialog).findByRole("button", { name: "Download one.pdf" })).toBeInTheDocument();
    expect(await within(dialog).findByText(/retired the form “Old Form”\./)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Name/)).toHaveAttribute("readonly");
    for (const name of ["Save details", "Retire form", "Put up new revision", "Pick file"])
      expect(within(dialog).queryByRole("button", { name })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("New revision number")).not.toBeInTheDocument();
  });

  it("opens a retired form from its link for HR", async () => {
    asHr();
    const form = seedRetired();
    renderPage(`/files?tab=forms&form=${form.id}`);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/^Name/)).toHaveValue("Old Form");
  });

  it("gives everyone else no retired control, no retired form and no way in by link", async () => {
    const form = seedRetired();
    seedForm();
    renderPage(`/files?tab=forms&form=${form.id}`);
    await screen.findByText("Leave Request");
    expect(retiredSwitch()).not.toBeInTheDocument();
    expect(screen.queryByText("Old Form")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  const openForm = async (over) => {
    asHr();
    const form = seedForm(over);
    renderPage();
    const user = setupUser();
    await user.click(await screen.findByText("Leave Request"));
    return { form, user, dialog: await screen.findByRole("dialog") };
  };
  const pickFile = (user) => user.upload(document.querySelector('input[type="file"]'), new File(["%PDF"], "v2.pdf", { type: "application/pdf" }));
  const noFile = /the blank form will be “Not set”/;
  const noNumber = /the revision will be “Not set”/;

  it("warns, before the new revision goes up, what would become Not set", async () => {
    const { user, dialog } = await openForm({ revision: "1", file_path: "hr/one.pdf", file_name: "one.pdf" });
    expect(within(dialog).queryByText(noFile)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(noNumber)).not.toBeInTheDocument();
    const number = within(dialog).getByLabelText("New revision number");
    await user.type(number, "2");
    expect(within(dialog).getByText(noFile)).toBeInTheDocument();
    expect(within(dialog).queryByText(noNumber)).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Put up new revision" })).toBeEnabled();
    await pickFile(user);
    expect(within(dialog).queryByText(noFile)).not.toBeInTheDocument();
    await user.clear(number);
    expect(within(dialog).getByText(noNumber)).toBeInTheDocument();
  });

  it("does not warn about a file or revision the form never had", async () => {
    const { user, dialog } = await openForm();
    await user.type(within(dialog).getByLabelText("New revision number"), "2");
    expect(within(dialog).queryByText(noFile)).not.toBeInTheDocument();
  });

  it("keeps unsaved details through a new revision, and saving them does not bring the old revision back", async () => {
    stubRpc("new_company_form_revision", async (args) => {
      await supabase.from("company_forms").update({ revision: args.p_revision }).eq("id", args.p_form_id);
      return null;
    });
    const saved = calls("edit_company_form");
    const { form, user, dialog } = await openForm({ revision: "1" });
    const code = within(dialog).getByLabelText(/^Code/);
    await user.clear(code);
    await user.type(code, "TG-99");
    const number = within(dialog).getByLabelText("New revision number");
    await user.type(number, "2");
    await user.click(within(dialog).getByRole("button", { name: "Put up new revision" }));
    await waitFor(() => expect(within(dialog).getByLabelText(/^Revision$/)).toHaveValue("2"));
    expect(number).toHaveValue("");
    expect(code).toHaveValue("TG-99");
    await user.click(within(dialog).getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(saved).toEqual([{ p_form_id: form.id, p_name: "Leave Request", p_code: "TG-99", p_revision: "2", p_department: "Human resources" }]),
    );
  });
});
