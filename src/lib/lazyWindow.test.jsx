import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-hot-toast", () => ({ default: { error: vi.fn() } }));
vi.mock("./staleAssets", async (original) => ({
  ...(await original()),
  repairRememberedMisses: vi.fn(async () => false),
  reloadOncePerMinute: vi.fn(() => false),
}));

// Under Vitest the helper starts every load at once (see LOAD_ON_DEFINE). These
// tests are about the browser's behaviour, so they load it as a build would run.
let lazy;
let toast;
let staleAssets;
beforeEach(async () => {
  vi.stubEnv("MODE", "production");
  // A fresh copy per test: the window list is module state.
  vi.resetModules();
  lazy = await import("./lazyWindow");
  toast = (await import("react-hot-toast")).default;
  vi.mocked(toast.error).mockClear();
  staleAssets = await import("./staleAssets");
  vi.mocked(staleAssets.repairRememberedMisses).mockReset().mockResolvedValue(false);
  vi.mocked(staleAssets.reloadOncePerMinute).mockReset().mockReturnValue(false);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// A window that records the props of every render.
function windowModule(renders) {
  return {
    default: function Window(props) {
      renders.push(props);
      return props.isOpen ? <div data-testid="window">open</div> : <div data-testid="window">closed</div>;
    },
  };
}

describe("lazyWindow", () => {
  it("loads nothing until the window is first opened", () => {
    const load = vi.fn(() => new Promise(() => {}));
    const Window = lazy.lazyWindow(load);
    render(<Window isOpen={false} />);
    expect(load).not.toHaveBeenCalled();
    expect(screen.queryByTestId("window")).not.toBeInTheDocument();
  });

  it("loads on first open, mounts closed, then opens", async () => {
    const renders = [];
    const gate = deferred();
    const Window = lazy.lazyWindow(() => gate.promise, { mountClosedFirst: true });
    render(<Window isOpen />);
    await act(async () => gate.resolve(windowModule(renders)));
    await waitFor(() => expect(screen.getByTestId("window")).toHaveTextContent("open"));
    expect(renders[0].isOpen).toBe(false);
    expect(renders.at(-1).isOpen).toBe(true);
  });

  it("stays mounted after closing, so the closing animation can play", async () => {
    const renders = [];
    const Window = lazy.lazyWindow(async () => windowModule(renders));
    const { rerender } = render(<Window isOpen />);
    await screen.findByText("open");
    rerender(<Window isOpen={false} />);
    expect(screen.getByTestId("window")).toHaveTextContent("closed");
  });

  it("shows the loading bar count while a person waits, and not for a background fetch", async () => {
    const gate = deferred();
    const Window = lazy.lazyWindow(() => gate.promise);
    function Pending() {
      return <span data-testid="pending">{lazy.useWindowLoadsPending()}</span>;
    }
    render(
      <>
        <Pending />
        <Window isOpen />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("1"));
    await act(async () => gate.resolve(windowModule([])));
    await waitFor(() => expect(screen.getByTestId("pending")).toHaveTextContent("0"));
  });

  it("on a failed load: shows an error toast, closes the window, and tries again on the next open", async () => {
    const renders = [];
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(windowModule(renders));
    const onClose = vi.fn();
    const Window = lazy.lazyWindow(load, { name: "Test window" });
    const { rerender } = render(<Window isOpen onClose={onClose} />);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Could not open this window")));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByTestId("window")).not.toBeInTheDocument();

    rerender(<Window isOpen={false} onClose={onClose} />);
    rerender(<Window isOpen onClose={onClose} />);
    expect(await screen.findByText("open")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  describe("a file that would not load", () => {
    const gone = () => new Error("Failed to fetch dynamically imported module: /assets/Window-abc.js");

    it("opens on the same click when the browser only remembered it as missing", async () => {
      staleAssets.repairRememberedMisses.mockResolvedValue(true);
      const load = vi.fn().mockRejectedValueOnce(gone()).mockResolvedValue(windowModule([]));
      const onClose = vi.fn();
      const Window = lazy.lazyWindow(load);
      render(<Window isOpen onClose={onClose} />);
      expect(await screen.findByText("open")).toBeInTheDocument();
      expect(load).toHaveBeenCalledTimes(2);
      expect(onClose).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(staleAssets.reloadOncePerMinute).not.toHaveBeenCalled();
    });

    it("reloads the page when it is really gone, and leaves the window open for it", async () => {
      staleAssets.reloadOncePerMinute.mockReturnValue(true);
      const load = vi.fn().mockRejectedValue(gone());
      const onClose = vi.fn();
      const Window = lazy.lazyWindow(load);
      const { rerender } = render(<Window isOpen onClose={onClose} />);
      await waitFor(() => expect(staleAssets.reloadOncePerMinute).toHaveBeenCalledTimes(1));
      rerender(<Window isOpen onClose={onClose} />);
      await act(async () => {});
      expect(load).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("says so and closes when the page has just reloaded for it", async () => {
      const onClose = vi.fn();
      const Window = lazy.lazyWindow(() => Promise.reject(gone()));
      render(<Window isOpen onClose={onClose} />);
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(onClose).toHaveBeenCalled();
    });

    it("never reloads for an error in the window's own code", async () => {
      const Window = lazy.lazyWindow(() => Promise.reject(new TypeError("x is not a function")));
      render(<Window isOpen onClose={() => {}} />);
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(staleAssets.reloadOncePerMinute).not.toHaveBeenCalled();
    });
  });

  it("closes a window that has only onOpenChange when its load fails", async () => {
    const onOpenChange = vi.fn();
    const Window = lazy.lazyWindow(() => Promise.reject(new Error("offline")), { openProp: "open" });
    render(<Window open onOpenChange={onOpenChange} />);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("loads a closed window when asked to, without passing the request on", async () => {
    const renders = [];
    const Window = lazy.lazyWindow(async () => windowModule(renders));
    render(<Window isOpen={false} load />);
    expect(await screen.findByText("closed")).toBeInTheDocument();
    expect(renders.at(-1)).not.toHaveProperty("load");
  });

  it("a quiet window shows no toast when it fails", async () => {
    const Window = lazy.lazyWindow(() => Promise.reject(new Error("offline")), { openProp: null, quiet: true });
    render(<Window />);
    await act(async () => {});
    await act(async () => {});
    expect(toast.error).not.toHaveBeenCalled();
  });

  describe("background fetch after sign-in", () => {
    it("fetches each window when the browser is idle, as background work", async () => {
      const idleCallbacks = [];
      vi.stubGlobal("requestIdleCallback", (callback) => idleCallbacks.push(callback));
      const gate = deferred();
      const load = vi.fn(() => gate.promise);
      lazy.lazyWindow(load);
      lazy.prefetchWindowsWhenIdle();
      expect(load).not.toHaveBeenCalled();
      idleCallbacks.shift()();
      expect(load).toHaveBeenCalledTimes(1);
      // A failure now is nobody's click: the page must not reload, here or in main.jsx.
      const gone = new Error("Failed to fetch dynamically imported module: /assets/A.js");
      await act(async () => gate.reject(gone));
      expect(staleAssets.reloadOncePerMinute).not.toHaveBeenCalled();
      expect(lazy.isWindowError(gone)).toBe(true);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("skips windows marked not to prefetch", () => {
      const idleCallbacks = [];
      vi.stubGlobal("requestIdleCallback", (callback) => idleCallbacks.push(callback));
      const load = vi.fn(() => new Promise(() => {}));
      lazy.lazyWindow(load, { prefetch: false });
      lazy.prefetchWindowsWhenIdle();
      expect(idleCallbacks).toHaveLength(0);
      expect(load).not.toHaveBeenCalled();
    });

    it("does nothing when the browser asks to save data", () => {
      vi.stubGlobal("navigator", { ...navigator, connection: { saveData: true } });
      const idleCallbacks = [];
      vi.stubGlobal("requestIdleCallback", (callback) => idleCallbacks.push(callback));
      lazy.lazyWindow(() => new Promise(() => {}));
      lazy.prefetchWindowsWhenIdle();
      expect(idleCallbacks).toHaveLength(0);
    });
  });
});
