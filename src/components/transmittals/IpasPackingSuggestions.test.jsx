import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@/test/support";

import IpasPackingSuggestions from "./IpasPackingSuggestions";
import { transmittalService } from "@/services/transmittalService";

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/services/transmittalService", () => ({
  transmittalService: { ipasPackingFiles: vi.fn(), fetchIpasFile: vi.fn() },
}));

const one = (ipasId, ipasNumber, fileName, id = `${ipasId}-${fileName}`) => ({ id, ipasId, ipasNumber, fileName, url: `https://res.cloudinary.com/x/${fileName}` });

describe("Use this file from an IPAS's Packing List", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the files with the IPAS number and adds nothing until Use this file is clicked", async () => {
    transmittalService.ipasPackingFiles.mockResolvedValue([one("i1", "TGIPAS_1", "list.pdf")]);
    const onUse = vi.fn();
    renderWithProviders(<IpasPackingSuggestions ipas={[{ id: "i1", number: "TGIPAS_1" }]} used={[]} onUse={onUse} />);

    expect(await screen.findByText("list.pdf")).toBeInTheDocument();
    expect(screen.getByText(/TGIPAS_1/)).toBeInTheDocument();
    expect(onUse).not.toHaveBeenCalled();
  });

  it("copies the file in on click", async () => {
    transmittalService.ipasPackingFiles.mockResolvedValue([one("i1", "TGIPAS_1", "list.pdf")]);
    const file = new File(["%PDF"], "list.pdf", { type: "application/pdf" });
    transmittalService.fetchIpasFile.mockResolvedValue(file);
    const onUse = vi.fn().mockResolvedValue(undefined);
    renderWithProviders(<IpasPackingSuggestions ipas={[{ id: "i1", number: "TGIPAS_1" }]} used={[]} onUse={onUse} />);

    fireEvent.click(await screen.findByRole("button", { name: "Use list.pdf" }));
    await waitFor(() => expect(onUse).toHaveBeenCalledWith(file));
  });

  it("lists several IPAS files, each with its own number", async () => {
    transmittalService.ipasPackingFiles.mockResolvedValue([one("i1", "TGIPAS_1", "a.pdf"), one("i2", "TGIPAS_2", "b.png")]);
    renderWithProviders(<IpasPackingSuggestions ipas={[{ id: "i1", number: "TGIPAS_1" }, { id: "i2", number: "TGIPAS_2" }]} used={[]} onUse={vi.fn()} />);
    expect(await screen.findByText("a.pdf")).toBeInTheDocument();
    expect(screen.getByText("b.png")).toBeInTheDocument();
    expect(screen.getByText(/TGIPAS_2/)).toBeInTheDocument();
  });

  it("shows nothing when there are no files, or the person may not read the IPAS", async () => {
    transmittalService.ipasPackingFiles.mockResolvedValue([]);
    const { container } = renderWithProviders(<IpasPackingSuggestions ipas={[{ id: "i1", number: "TGIPAS_1" }]} used={[]} onUse={vi.fn()} />);
    await waitFor(() => expect(transmittalService.ipasPackingFiles).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="ipas-packing-suggestions"]')).toBeNull();
  });

  it("asks nothing when the slip has no IPAS line", () => {
    renderWithProviders(<IpasPackingSuggestions ipas={[]} used={[]} onUse={vi.fn()} />);
    expect(transmittalService.ipasPackingFiles).not.toHaveBeenCalled();
  });

  it("does not hide a suggestion because a hand-uploaded file has the same name", async () => {
    transmittalService.ipasPackingFiles.mockResolvedValue([one("i1", "TGIPAS_1", "list.pdf")]);
    renderWithProviders(<IpasPackingSuggestions ipas={[{ id: "i1", number: "TGIPAS_1" }]} used={[]} onUse={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Use list.pdf" })).toBeInTheDocument();
    expect(screen.queryByText("Added")).toBeNull();
  });

  it("marks a used file as added and blocks an unsupported type", async () => {
    transmittalService.ipasPackingFiles.mockResolvedValue([one("i1", "TGIPAS_1", "list.pdf"), one("i1", "TGIPAS_1", "sheet.xlsx")]);
    renderWithProviders(<IpasPackingSuggestions ipas={[{ id: "i1", number: "TGIPAS_1" }]} used={["i1-list.pdf"]} onUse={vi.fn()} />);

    expect(await screen.findByText("Added")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use list.pdf" })).toBeNull();
    expect(screen.getByRole("button", { name: "Use sheet.xlsx" })).toBeDisabled();
  });
});
