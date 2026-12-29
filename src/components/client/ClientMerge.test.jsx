import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import toast from "react-hot-toast";
import ClientMerge from "./ClientMerge";
import { clientService } from "../../services/clientService";

vi.mock("../../services/clientService", () => ({ clientService: { merge: vi.fn(), getOptions: vi.fn() } }));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ClientMerge company={{ id: "winner", name: "Northwind" }} duplicates={[{ id: "loser", name: "Northwind, Inc.", sorCount: 1 }]} />
    </QueryClientProvider>,
  );

describe("ClientMerge", () => {
  beforeEach(() => vi.clearAllMocks());

  // The confirmation closes before the answer comes: the answer still names the record that moved.
  it("asks first, merges the look-alike into this record and says so", async () => {
    clientService.merge.mockResolvedValue("winner");
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "Merge into this one" }));
    expect(clientService.merge).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Northwind, Inc. was merged into Northwind."));
    expect(clientService.merge).toHaveBeenCalledWith("loser", "winner");
    expect(toast.error).not.toHaveBeenCalled();
  });
});
