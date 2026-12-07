import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import toast from "react-hot-toast";
import { renderWithProviders } from "@/test/support";

import TransmittalForm from "./TransmittalForm";
import { transmittalService } from "@/services/transmittalService";

vi.mock("react-hot-toast", () => {
  const toast = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() });
  return { default: toast };
});
vi.mock("@/services/transmittalService", () => ({
  transmittalService: {
    create: vi.fn(),
    submit: vi.fn(),
    attachPackingFiles: vi.fn(),
    canPrepare: vi.fn(),
    listPickable: vi.fn(async () => []),
    pickableLines: vi.fn(async () => []),
  },
}));
vi.mock("@/services/ipasService", () => ({
  ipasService: { listOptions: vi.fn(async () => []), findByNumber: vi.fn() },
}));
vi.mock("@/services/companyService", () => ({
  companyService: { getCompanies: vi.fn(async () => []) },
}));

const pdf = (name) => new File(["%PDF-1"], name, { type: "application/pdf" });
const pick = (files) => fireEvent.change(document.querySelector('[data-slot="file-input"]:not([disabled])'), { target: { files } });
const renderForm = (props) =>
  renderWithProviders(
    <MemoryRouter>
      <TransmittalForm onSaved={vi.fn()} {...props} />
    </MemoryRouter>,
  );

describe("Packing List files while raising a Transmittal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transmittalService.create.mockResolvedValue({ id: "new-1", number: "TG03_0042", warnings: [] });
  });

  it("holds the chosen files, lets one be taken off, and uploads the rest after the save", async () => {
    const onSaved = vi.fn();
    transmittalService.attachPackingFiles.mockImplementation(async (_id, files) => ({ added: files, failed: [] }));
    renderForm({ onSaved });

    const [a, b] = [pdf("a.pdf"), pdf("b.pdf")];
    pick([a, b]);
    expect(await screen.findByText("a.pdf")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove b.pdf" }));
    expect(screen.queryByText("b.pdf")).not.toBeInTheDocument();
    expect(transmittalService.attachPackingFiles).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Save draft/ }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("new-1", expect.anything()));
    expect(transmittalService.attachPackingFiles).toHaveBeenCalledWith("new-1", [a]);
  });

  it("stays on the saved draft and names the file that failed", async () => {
    const onSaved = vi.fn();
    const bad = pdf("bad.pdf");
    transmittalService.attachPackingFiles.mockResolvedValue({ added: [], failed: [{ file: bad, error: new Error("nope") }] });
    renderForm({ onSaved });

    pick([bad]);
    fireEvent.click(await screen.findByRole("button", { name: /Save draft/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/TG03_0042 is saved as a draft, but bad\.pdf did not upload/)));
    // It never submits, and it leaves for the saved draft (not a second Save on the form).
    expect(transmittalService.submit).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith("new-1", expect.anything());
    expect(transmittalService.create).toHaveBeenCalledTimes(1);
  });

  it("saves with no files and never calls the upload", async () => {
    const onSaved = vi.fn();
    renderForm({ onSaved });
    fireEvent.click(await screen.findByRole("button", { name: /Save draft/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(transmittalService.attachPackingFiles).not.toHaveBeenCalled();
  });
});
