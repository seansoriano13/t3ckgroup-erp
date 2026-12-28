/**
 * #2021 (ADR 0068): a record opened from a record replaces it. Back, in the window or in the
 * browser, returns to the first; a link opens a record alone; unsaved work is asked about.
 */
import { useState } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, Outlet, RouterProvider, useSearchParams } from "react-router";
import { describe, expect, it } from "vitest";

import RecordTrail from "./RecordTrail";
import ModalShell from "@/components/ui/ModalShell";
import { useRecordClose } from "@/hooks/useRecordTrail";
import { renderWithProviders, setupUser } from "@/test/support";
import { pageUnder, recordIdentity } from "@/utils/recordTrail";

/** `?open=task:<name>` windows over any page: one tab param, and a field that counts as unsaved. */
function ParamRecord() {
  const [params, setParams] = useSearchParams();
  const key = params.get("open");
  const [typed, setTyped] = useState("");
  if (!key?.startsWith("task:")) return null;
  const name = key.slice(5);
  const set = (next) => setParams(next, { replace: true });
  return (
    <ModalShell
      key={key}
      open
      size="record"
      crumbs={["Task", name]}
      dirty={typed !== ""}
      discardWhat="Task changes"
      onOpenChange={(open) => !open && set((prev) => (prev.delete("open"), prev.delete("view"), prev))}
    >
      <p data-testid="window">Task {name}, tab {params.get("view") ?? "summary"}</p>
      <button type="button" onClick={() => set((prev) => (prev.set("view", "items"), prev))}>Items tab</button>
      <button type="button" onClick={() => setTyped("x")}>Type something</button>
      <Link to="?open=task:B">Open B</Link>
      <Link to="/purchasing/ipas/7">Open IPAS</Link>
    </ModalShell>
  );
}

function IpasRecord() {
  const close = useRecordClose("/purchasing/ipas");
  return (
    <ModalShell open size="record" crumbs={["IPAS", "7"]} onOpenChange={(open) => !open && close()}>
      <p data-testid="window">IPAS 7</p>
      <Link to="?open=task:B">Open B</Link>
    </ModalShell>
  );
}

function start(entry) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <ParamRecord />
            <RecordTrail />
          </>
        ),
        children: [
          { path: "/tasks", element: <p>Tasks page</p> },
          { path: "/purchasing/ipas", element: <p>IPAS list</p> },
          { path: "/purchasing/ipas/:id", element: <IpasRecord /> },
        ],
      },
    ],
    { initialEntries: [entry] },
  );
  renderWithProviders(<RouterProvider router={router} />);
  const address = () => router.state.location.pathname + router.state.location.search.replace(/%3A/g, ":");
  return { router, address, user: setupUser() };
}

const windowText = () => screen.getAllByTestId("window").map((el) => el.textContent);

describe("a second record", () => {
  it("replaces the first, and Back returns to it on the tab it was on", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("button", { name: "Items tab" }));
    await user.click(screen.getByRole("link", { name: "Open B" }));

    await user.click(await screen.findByRole("button", { name: "Back to Task A" }));
    await waitFor(() => expect(windowText()).toEqual(["Task A, tab items"]));
    expect(address()).toBe("/tasks?open=task:A&view=items");
    expect(screen.queryByRole("button", { name: /^Back to/ })).not.toBeInTheDocument();
  });

  it("keeps Back while it changes tabs, and the browser's Back does the same", async () => {
    const { user, router, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open B" }));
    await screen.findByRole("button", { name: "Back to Task A" });
    await user.click(screen.getByRole("button", { name: "Items tab" }));
    expect(await screen.findByRole("button", { name: "Back to Task A" })).toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(address()).toBe("/tasks?open=task:A");
  });

  it("closes to the page, not to the first record", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open B" }));
    await screen.findByRole("button", { name: "Back to Task A" });

    await user.click(screen.getByRole("button", { name: "Close window" }));
    await waitFor(() => expect(screen.queryByTestId("window")).not.toBeInTheDocument());
    expect(address()).toBe("/tasks");
  });

  it("has no Back when its link is opened directly", async () => {
    start("/tasks?open=task:B");
    expect(await screen.findByTestId("window")).toHaveTextContent("Task B");
    expect(screen.queryByRole("button", { name: /^Back to/ })).not.toBeInTheDocument();
  });

  it("takes a record page's place instead of opening over it", async () => {
    const { user, address } = start("/purchasing/ipas/7");
    await user.click(await screen.findByRole("link", { name: "Open B" }));

    await screen.findByRole("button", { name: "Back to IPAS 7" });
    expect(address()).toBe("/purchasing/ipas?open=task:B");
    expect(windowText()).toEqual(["Task B, tab summary"]);
  });

  it("closes a record page to the page the first record was over", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open IPAS" }));
    await screen.findByRole("button", { name: "Back to Task A" });

    await user.click(screen.getByRole("button", { name: "Close window" }));
    await waitFor(() => expect(address()).toBe("/tasks"));
  });

  it("asks before replacing unsaved work", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("button", { name: "Type something" }));
    await user.click(screen.getByRole("link", { name: "Open B" }));

    expect(await screen.findByText("Discard this Task changes?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(address()).toBe("/tasks?open=task:A");

    await user.click(screen.getByRole("link", { name: "Open B" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await screen.findByRole("button", { name: "Back to Task A" });
    expect(address()).toBe("/tasks?open=task:B");
  });
});

describe("which record an address shows", () => {
  const at = (path) => {
    const [pathname, search = ""] = path.split("?");
    return { pathname, search };
  };

  it("is the same record on another tab, and none for a list", () => {
    expect(recordIdentity(at("/purchasing/ipas/7?open=items&view=chat"))).toBe("/purchasing/ipas/7");
    expect(recordIdentity(at("/sors?open=sor:1&view=pms"))).toBe(recordIdentity(at("/sors?open=sor:1")));
    expect(recordIdentity(at("/purchasing/ipas/settings"))).toBeNull();
    expect(recordIdentity(at("/purchasing/transmittals/new"))).toBeNull();
    expect(recordIdentity(at("/sors?status=won"))).toBeNull();
  });

  it("sits on its list, or on the page without it", () => {
    expect(pageUnder(at("/costing-matrix/1"))).toBe("/costing-matrix");
    expect(pageUnder(at("/sors?status=won&open=sor:1&view=pms"))).toBe("/sors?status=won");
    expect(pageUnder(at("/sors/commission?tab=releases&release=1"))).toBe("/sors/commission?tab=releases");
  });
});
