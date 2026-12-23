import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import FilesPage from "@/pages/files/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc, seedStorageObject } from "@/test/msw/server";
import { insertRow } from "@/test/db/store";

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
  auth.user = { id: EMPLOYEE, is_hr: true };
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
    await setupUser().click(screen.getByRole("tab", { name: "Forms" }));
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
});
