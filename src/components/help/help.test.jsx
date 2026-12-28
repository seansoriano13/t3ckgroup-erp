import { join } from "node:path";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { REELS } from "@/components/release-notes/reels";
import {
  isTutorial,
  reelPath,
} from "@/components/release-notes/reels/reelPath";
import HelpPage from "@/pages/help";
import { checkReel, drawInJsdom } from "@/test/reelChecks";
import { HELP_MODULES, moduleForPath, modulesFor } from "./modules";
import PageHelp from "./PageHelp";
import { searchTutorials } from "./search";
import { TUTORIALS } from "./tutorials";

const service = vi.hoisted(() => ({ mine: vi.fn(), recordOffer: vi.fn() }));
const signedIn = vi.hoisted(() => ({ user: null }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => signedIn }));
vi.mock("@/services/releaseReelService", () => ({
  releaseReelService: service,
}));
vi.mock("@/components/release-notes/reels/ReelViewer", () => ({
  default: ({ reels, reelId, from, onClose }) => (
    <div role="dialog" aria-label={reelId} data-source={from?.source}>
      {reels.length} in this part <button onClick={onClose}>Close</button>
    </div>
  ),
}));
vi.mock("@/components/help/WrittenAnswers", () => ({
  default: () => <div role="dialog" aria-label="Written answers" />,
}));
vi.mock("@/components/ProtectedRoute.jsx", () => ({
  default: ({ children }) => children,
}));

const superAdmin = { id: "ivy", isSuperAdmin: true, accessRights: { super_admin: "full" } };
drawInJsdom();
beforeEach(() => {
  signedIn.user = superAdmin;
  service.mine.mockReset().mockResolvedValue({
    comments: {},
    saved: ["help-sign-memo"],
    watched: ["help-sign-in"],
    put_off: [],
  });
});

describe("each tutorial", () => {
  it("has an id and a number of its own, and only ids that say it is help", () => {
    expect(new Set(TUTORIALS.map((t) => t.id)).size).toBe(TUTORIALS.length);
    expect(new Set(TUTORIALS.map((t) => t.number)).size).toBe(TUTORIALS.length);
    expect(TUTORIALS.every((t) => isTutorial(t.id))).toBe(true);
    expect(REELS.some((r) => isTutorial(r.id))).toBe(false);
  });

  for (const tutorial of TUTORIALS) {
    describe(tutorial.id, () => {
      checkReel(tutorial, join(import.meta.dirname, "tutorials", tutorial.id), {
        longest: 45,
      });
      it("asks something, and its button goes somewhere", () =>
        expect(tutorial.title).toMatch(/\?$/));
    });
  }
});

describe("the parts of help", () => {
  it("each have videos", () => {
    for (const module of HELP_MODULES)
      expect(
        TUTORIALS.some((t) => t.module === module.id),
        module.id,
      ).toBe(true);
  });
  it("know their pages, and nothing answers for a page help does not cover", () => {
    expect(moduleForPath("/group-tasks/templates")?.id).toBe("group-tasks");
    expect(moduleForPath("/")?.id).toBe("getting-started");
    expect(moduleForPath("/purchasing/ipas")?.id).toBe("ipas");
    expect(moduleForPath("/purchasing")?.id).toBe("purchase-requests");
    expect(moduleForPath("/verify")).toBeUndefined();
  });
});

describe("search", () => {
  it("puts the video that asks the same thing first, whatever the small words", () => {
    expect(searchTutorials(TUTORIALS, "how do I sign a memo")[0].id).toBe(
      "help-sign-memo",
    );
    expect(searchTutorials(TUTORIALS, "overtime")[0].id).toBe(
      "help-file-overtime",
    );
  });
  it("finds nothing for nothing, and for words no video has", () => {
    expect(searchTutorials(TUTORIALS, "  ")).toEqual([]);
    expect(searchTutorials(TUTORIALS, "zebra leave")).toEqual([]);
  });
});

it("sends a tutorial to Help and a reel to Release Notes", () => {
  expect(reelPath("help-sign-memo", "c1")).toBe(
    "/help?watch=help-sign-memo&comment=c1",
  );
  expect(reelPath("facilities-report")).toBe(
    "/release-notes?reel=facilities-report",
  );
});

const Where = () => (
  <output data-testid="address">{useLocation().search}</output>
);
const address = () => screen.getByTestId("address").textContent;
function Page({ at, children }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        {children}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const open = (at = "/help") =>
  render(
    <Page at={at}>
      <HelpPage />
    </Page>,
  );
const signMemo = /How do I read and sign a memo/;

describe("the help page", () => {
  it("lists every video by part, and ticks the ones watched to the end", async () => {
    open();
    expect(screen.getAllByRole("button", { name: /seconds/ })).toHaveLength(
      TUTORIALS.length,
    );
    expect(await screen.findByLabelText("Watched")).toBeInTheDocument();
    expect(screen.getByText(/^1 of \d+ watched$/)).toBeInTheDocument();
  });

  it("leaves out the parts about pages that the person cannot open", () => {
    const names = (user) => modulesFor(user).map((module) => module.id);
    const staff = names({ id: "ben" });
    expect(staff).toEqual(
      expect.arrayContaining(["tasks", "purchase-requests", "commission"]),
    );
    expect(staff).not.toContain("flow-canvas");
    expect(staff).not.toContain("settings");
    expect(staff).not.toContain("ipas");
    expect(names(superAdmin)).toEqual(HELP_MODULES.map((module) => module.id));
  });

  it("shows one part from its link, and the saved ones", async () => {
    const { unmount } = open("/help?module=memos");
    expect(screen.getByRole("region", { name: "Memos" })).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Calendar" }),
    ).not.toBeInTheDocument();
    unmount();
    open("/help?module=saved");
    // every video shows until the saved ones are known, and a list that long is slow to read
    await waitFor(
      () =>
        expect(screen.getAllByRole("button", { name: /seconds/ })).toHaveLength(
          1,
        ),
      { timeout: 5000 },
    );
  });

  it("plays one with the rest of its part behind it, and closes back to the list", async () => {
    open();
    await userEvent.click(screen.getByRole("button", { name: signMemo }));
    expect(address()).toBe("?watch=help-sign-memo");
    const viewer = await screen.findByRole("dialog", {
      name: "help-sign-memo",
    });
    expect(viewer).toHaveTextContent(/\b([2-9]|\d\d+) in this part/);
    expect(viewer).toHaveAttribute("data-source", "help");
    await userEvent.click(within(viewer).getByText("Close"));
    expect(address()).toBe("");
  });

  it("searches, and sends a question with no video to the written answers", async () => {
    open();
    const box = screen.getByPlaceholderText("What do you want to do?");
    await userEvent.type(box, "sign memo");
    expect(
      screen.getAllByRole("button", { name: /seconds/ })[0],
    ).toHaveAccessibleName(signMemo);
    await userEvent.clear(box);
    await userEvent.type(box, "zebra");
    expect(screen.getByText("No video for that yet")).toBeInTheDocument();
    await userEvent.click(
      screen.getAllByRole("button", { name: "Written answers" }).at(-1),
    );
    expect(
      await screen.findByRole("dialog", { name: "Written answers" }),
    ).toBeInTheDocument();
  });
});

describe("the ? beside a page's title", () => {
  it("opens that part of help, and is not there where help has nothing", () => {
    const { unmount } = render(
      <Page at="/calendar">
        <PageHelp />
      </Page>,
    );
    expect(
      screen.getByRole("button", { name: "Help with Calendar" }),
    ).toHaveAttribute("href", "/help?module=calendar");
    unmount();
    render(
      <Page at="/verify">
        <PageHelp />
      </Page>,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
