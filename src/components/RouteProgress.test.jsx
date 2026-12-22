import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { createTestQueryClient } from "../test/support";
import RouteProgress from "./RouteProgress";

const bar = () => screen.queryByRole("progressbar", { name: "Loading page" });
// Waits in real time without `act`, which would hold every state change back until the wait is over.
const wait = (ms) => {
  const end = performance.now() + ms;
  return waitFor(() => expect(performance.now()).toBeGreaterThanOrEqual(end), { timeout: ms + 1000 });
};

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function open(routes) {
  const router = createMemoryRouter([{ element: <><RouteProgress /><Outlet /></>, children: [{ path: "/", element: <p>Home</p> }, ...routes] }]);
  render(<QueryClientProvider client={createTestQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

describe("RouteProgress", () => {
  it("shows from the click through the page's code and its first data, then leaves", async () => {
    const code = deferred();
    const data = deferred();
    const Page = () => <p>{useQuery({ queryKey: ["page"], queryFn: () => data.promise }).data ?? "Waiting"}</p>;
    const router = open([{ path: "/slow", lazy: () => code.promise }]);
    await wait(500);
    expect(bar()).toBeNull();

    act(() => void router.navigate("/slow"));
    await waitFor(() => expect(bar()).toBeInTheDocument());
    await act(async () => code.resolve({ Component: Page }));
    expect(await screen.findByText("Waiting")).toBeInTheDocument();
    await wait(400);
    expect(bar()).toBeInTheDocument();

    await act(async () => data.resolve("Ready"));
    await waitFor(() => expect(bar()).toBeNull());
  });

  it("stays away for a page that opens at once", async () => {
    const router = open([{ path: "/quick", element: <p>Quick</p> }]);
    await wait(500);
    act(() => void router.navigate("/quick"));
    for (let i = 0; i < 8; i++) {
      await wait(50);
      expect(bar()).toBeNull();
    }
  });
});
