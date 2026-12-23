import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";

import PackingListsRetiredPage from "@/pages/purchasing/packing-lists";
import PackingListRetiredRecordPage from "@/pages/purchasing/packing-lists/[id]";
import { renderWithProviders } from "@/test/support";

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u-me", name: "Pat", accessRights: { purchasing: "full" } }, isAuthLoading: false }),
}));

/**
 * #1539: Packing Lists are retired. An old link, bookmark or notification lands on one plain message
 * with a way to Transmittals, and calls no service.
 */
describe("An old Packing List link", () => {
  const open = (path) =>
    renderWithProviders(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/purchasing/packing-lists" element={<PackingListsRetiredPage />} />
          <Route path="/purchasing/packing-lists/:id" element={<PackingListRetiredRecordPage />} />
        </Routes>
      </MemoryRouter>,
    );

  it.each([
    ["the list", "/purchasing/packing-lists"],
    ["one record", "/purchasing/packing-lists/11111111-1111-4111-8111-111111111111"],
  ])("says Packing Lists are no longer used on %s, with a way to Transmittals", async (_name, path) => {
    open(path);
    expect(await screen.findByText("Packing Lists are no longer used")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Transmittals" })).toHaveAttribute("href", "/purchasing/transmittals");
  });
});
