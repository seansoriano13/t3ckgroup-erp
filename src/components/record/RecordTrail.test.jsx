/**
 * #2021 (ADR 0068): a record opened from a record replaces it. Back, in the window or in the
 * browser, returns to the first; a link opens a record alone; unsaved work is asked about.
 */
import { useState } from "react";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, MemoryRouter, Outlet, RouterProvider, useSearchParams } from "react-router";
import { describe, expect, it } from "vitest";

import RecordTrail from "./RecordTrail";
import ModalShell from "@/components/ui/ModalShell";
import SlideOver from "@/components/ui/SlideOver";
import { useRecordParam } from "@/hooks/useRecordParam";
import { useRecordClose } from "@/hooks/useRecordTrail";
import { renderWithProviders, setupUser } from "@/test/support";
import { pageUnder, recordIdentity, unstacked } from "@/utils/recordTrail";

/** `?open=task:<name>` windows over any page: one tab param, and a field that counts as unsaved. */
function ParamRecord() {
  const [params, setParams] = useSearchParams();
  const key = params.get("open");
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState(null);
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
      discardWhat="Task"
      onOpenChange={(open) => !open && set((prev) => (prev.delete("open"), prev.delete("view"), prev))}
    >
      <p data-testid="window">Task {name}, tab {params.get("view") ?? "summary"}</p>
      <button type="button" onClick={() => set((prev) => (prev.set("view", "items"), prev))}>Items tab</button>
      <button type="button" onClick={() => setTyped("x")}>Type something</button>
      <Link to="?open=task:B">Open B</Link>
      <Link to="/purchasing/ipas/7">Open IPAS</Link>
      <Link to="?open=task:B&chat=task:B">Open its chat</Link>
      <Link to="/sors?open=task:B">Open B on SORs</Link>
      <button type="button" onClick={() => setNote("")}>Add a note</button>
      <Link to="?open=task:C">Open C</Link>
      <ModalShell open={note !== null} dirty={Boolean(note)} discardWhat="note" crumbs={["Note"]} onOpenChange={(open) => !open && setNote(null)}>
        <button type="button" onClick={() => setNote("x")}>Write the note</button>
        <Link to="?open=task:C">A notification for C</Link>
      </ModalShell>
    </ModalShell>
  );
}

/** A list page whose `?record=` slide-over opens a record window. */
function Queue() {
  const [params] = useSearchParams();
  const id = params.get("record");
  return (
    <>
      <p>Queue page</p>
      <SlideOver record={id} crumb="Queue" identity={(ref) => ({ ref, title: "A request" })} onClose={() => {}}>
        {() => <Link to={`?record=${id}&open=task:B`}>Open B</Link>}
      </SlideOver>
    </>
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
          { path: "/sors", element: <p>SORs page</p> },
          { path: "/queue", element: <Queue /> },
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

    expect(await screen.findByText("Discard this Task?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(address()).toBe("/tasks?open=task:A");

    await user.click(screen.getByRole("link", { name: "Open B" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await screen.findByRole("button", { name: "Back to Task A" });
    expect(address()).toBe("/tasks?open=task:B");
  });
});

describe("unsaved work", () => {
  it("is discarded once when Back leaves the second record", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open B" }));
    await screen.findByRole("button", { name: "Back to Task A" });
    await user.click(screen.getByRole("button", { name: "Type something" }));
    await user.click(screen.getByRole("button", { name: "Back to Task A" }));

    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(address()).toBe("/tasks?open=task:A"));
    expect(screen.queryByRole("button", { name: "Discard" })).not.toBeInTheDocument();
  });

  it("is asked about when it is in a form over the record", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("button", { name: "Add a note" }));
    await user.click(await screen.findByRole("button", { name: "Write the note" }));
    await user.click(screen.getByRole("link", { name: "A notification for C" }));

    expect(await screen.findByText("Discard this note?")).toBeInTheDocument();
    expect(address()).toBe("/tasks?open=task:A");
  });
});

describe("a record opened from a slide-over", () => {
  it("takes its place, and Back returns to it", async () => {
    const { user, address } = start("/queue?record=Q-1");
    await user.click(await screen.findByRole("link", { name: "Open B" }));

    await waitFor(() => expect(address()).toBe("/queue?open=task:B"));
    await user.click(await screen.findByRole("button", { name: "Back to Q-1" }));
    await waitFor(() => expect(address()).toBe("/queue?record=Q-1"));
    expect(screen.queryByTestId("window")).not.toBeInTheDocument();
  });
});

it("reads a slide-over as shut while a record is named beside it", () => {
  const at = (path) =>
    renderHook(() => useRecordParam(), { wrapper: ({ children }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter> }).result.current.recordId;
  expect(at("/queue?record=Q-1&open=task:B")).toBeNull();
  // On the IPAS page `?open=` names a section, not a record.
  expect(at("/queue?record=Q-1&open=items")).toBe("Q-1");
});

describe("Back and close stay true", () => {
  it("keeps Back when the same record pushes a new address", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open B" }));
    await screen.findByRole("button", { name: "Back to Task A" });
    await user.click(screen.getByRole("link", { name: "Open its chat" }));

    await user.click(await screen.findByRole("button", { name: "Back to Task A" }));
    await waitFor(() => expect(address()).toBe("/tasks?open=task:A"));
  });

  it("closes to the page under the first record when the second is on another page", async () => {
    const { user, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open B on SORs" }));
    await screen.findByRole("button", { name: "Back to Task A" });

    await user.click(screen.getByRole("button", { name: "Close window" }));
    await waitFor(() => expect(address()).toBe("/tasks"));
  });

  it("has no Back when the entry behind no longer holds that record", async () => {
    const { user, router, address } = start("/tasks?open=task:A");
    await user.click(await screen.findByRole("link", { name: "Open B" }));
    await user.click(await screen.findByRole("button", { name: "Back to Task A" }));
    await waitFor(() => expect(address()).toBe("/tasks?open=task:A"));
    await user.click(screen.getByRole("button", { name: "Close window" }));
    await waitFor(() => expect(address()).toBe("/tasks"));

    await act(() => router.navigate(1));
    expect(await screen.findByTestId("window")).toHaveTextContent("Task B");
    expect(screen.queryByRole("button", { name: /^Back to/ })).not.toBeInTheDocument();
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

  it("drops a release's group of lines with the release", () => {
    const release = "/sors/commission?tab=releases&release=1&lines=held_back";
    expect(pageUnder(at(release))).toBe("/sors/commission?tab=releases");
    expect(unstacked(at(`${release}&open=sor:2`))).toBe("/sors/commission?tab=releases&open=sor:2");
  });
});
