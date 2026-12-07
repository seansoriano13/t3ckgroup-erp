import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import toast from "react-hot-toast";
import { renderWithProviders } from "@/test/support";

import PackingListSection from "./PackingListSection";
import { transmittalService } from "@/services/transmittalService";

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/services/transmittalService", () => ({
  transmittalService: {
    attachPackingFiles: vi.fn(),
    removePackingFile: vi.fn(),
    packingFileUrl: vi.fn(),
  },
}));

const slip = (files = []) => ({
  id: "t1",
  packingFiles: files.map((name, i) => ({ id: `f${i}`, file_name: name, storage_path: `t1/${name}` })),
});
const pdf = (name = "list.pdf") => new File(["%PDF-1"], name, { type: "application/pdf" });
const pick = (files) => {
  const input = document.querySelector('[data-slot="file-input"]');
  fireEvent.change(input, { target: { files } });
};

describe("Packing List files on a saved Transmittal", () => {
  beforeEach(() => vi.clearAllMocks());

  it("adds several files at once and tells the record to re-read", async () => {
    const onChanged = vi.fn();
    transmittalService.attachPackingFiles.mockImplementation(async (_id, files) => ({ added: files, failed: [] }));
    renderWithProviders(<PackingListSection transmittal={slip()} canChange onChanged={onChanged} />);

    const [a, b] = [pdf("a.pdf"), pdf("b.pdf")];
    pick([a, b]);

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(transmittalService.attachPackingFiles).toHaveBeenCalledWith("t1", [a, b]);
  });

  it("refuses Excel with 'save it as PDF first' and never uploads it", async () => {
    renderWithProviders(<PackingListSection transmittal={slip()} canChange onChanged={vi.fn()} />);
    pick([new File(["x"], "list.xlsx")]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("list.xlsx can't be added. Save it as PDF first."));
    expect(transmittalService.attachPackingFiles).not.toHaveBeenCalled();
  });

  it("opens a file through a signed link", async () => {
    transmittalService.packingFileUrl.mockResolvedValue("https://signed.example/list.pdf");
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderWithProviders(<PackingListSection transmittal={slip(["list.pdf"])} canChange={false} onChanged={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Open list.pdf" }));

    await waitFor(() => expect(open).toHaveBeenCalledWith("https://signed.example/list.pdf", "_blank", "noopener"));
    expect(transmittalService.packingFileUrl).toHaveBeenCalledWith("t1/list.pdf");
    open.mockRestore();
  });

  it("removes a file", async () => {
    const onChanged = vi.fn();
    transmittalService.removePackingFile.mockResolvedValue();
    renderWithProviders(<PackingListSection transmittal={slip(["list.pdf"])} canChange onChanged={onChanged} />);

    fireEvent.click(screen.getByRole("button", { name: "Remove list.pdf" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(transmittalService.removePackingFile).toHaveBeenCalledWith(expect.objectContaining({ id: "f0", storage_path: "t1/list.pdf" }));
  });

  it("names the file that failed and keeps the ones that went", async () => {
    const onChanged = vi.fn();
    const [ok, bad] = [pdf("ok.pdf"), pdf("bad.pdf")];
    transmittalService.attachPackingFiles.mockResolvedValue({ added: [ok], failed: [{ file: bad, error: { message: "transmittal_attach_packing_file: boom" } }] });
    renderWithProviders(<PackingListSection transmittal={slip()} canChange onChanged={onChanged} />);

    pick([ok, bad]);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/bad.pdf could not be added/)));
    expect(onChanged).toHaveBeenCalled();
  });

  it("gives a reader who cannot change files only the open links", () => {
    renderWithProviders(<PackingListSection transmittal={slip(["list.pdf"])} canChange={false} onChanged={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Open list.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove list.pdf" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Add Packing List files")).not.toBeInTheDocument();
  });
});
