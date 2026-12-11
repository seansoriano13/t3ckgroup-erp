import { describe, it, expect, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import FilesPage from "@/pages/files/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc } from "@/test/msw/server";

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "e1" }, isAuthLoading: false }),
}));

const row = (over) => ({
  url: "https://files.test/a.pdf",
  name: "a.pdf",
  mime_type: "application/pdf",
  bytes: 2048,
  module: "IPAS",
  record_id: "11111111-1111-4111-8111-111111111111",
  record_label: "IPAS-0001",
  uploaded_by: { id: "e2", name: "Ana Cruz" },
  uploaded_at: "2026-12-01T01:00:00Z",
  storage_path: null,
  total_count: 1,
  ...over,
});

const renderPage = () =>
  renderWithProviders(
    <MemoryRouter initialEntries={["/files"]}>
      <FilesPage />
    </MemoryRouter>,
  );

describe("Files page", () => {
  it("lists files with their module, record and who put them there, and opens the file in a new tab", async () => {
    stubRpc("file_library", () => [row()]);
    renderPage();
    const link = await screen.findByRole("link", { name: "a.pdf" });
    expect(link).toHaveAttribute("href", "https://files.test/a.pdf");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText("IPAS-0001")).toBeInTheDocument();
    expect(screen.getByText("Ana Cruz")).toBeInTheDocument();
  });

  it("says so when there are no files", async () => {
    stubRpc("file_library", () => []);
    renderPage();
    expect(await screen.findByText("No files yet")).toBeInTheDocument();
  });

  it("searches by name", async () => {
    const seen = [];
    stubRpc("file_library", (args) => {
      seen.push(args.p_query);
      return [row()];
    });
    renderPage();
    await screen.findByRole("link", { name: "a.pdf" });
    await setupUser().type(screen.getByLabelText("Search files by name"), "quote");
    await waitFor(() => expect(seen).toContain("quote"));
  });
});
