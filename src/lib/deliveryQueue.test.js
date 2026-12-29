import { beforeEach, describe, expect, it, vi } from "vitest";

import { enqueue, flush, isRefusal } from "./deliveryQueue";
import { getPhoto, putPhoto, queuedCheckIds, readQueue } from "./deliveryStore";

/** The delivery checklist's offline queue (#2012). */

const USER = "user-1";
const line = (at, over = {}) => ({
  key: "line:l-1",
  type: "line",
  opportunityId: "o-1",
  checkId: "c-1",
  lineId: "l-1",
  at,
  state: { ticked: true, counted: 2, going: 2, note: null },
  ...over,
});
const save = { key: "save", type: "save", opportunityId: "o-1", checkId: "c-1", at: "t9", outcome: "all_set" };
const noSignal = () => Object.assign(new Error("TypeError: Failed to fetch"), { code: "" });
const service = (over = {}) => ({
  putLine: vi.fn().mockResolvedValue("saved"),
  save: vi.fn().mockResolvedValue(null),
  addPhoto: vi.fn().mockResolvedValue(),
  ...over,
});

beforeEach(() => window.localStorage.clear());

describe("keeping changes on the phone", () => {
  it("keeps only the latest change of a line, in its place, per person and check", () => {
    enqueue(USER, line("t1"));
    enqueue(USER, save);
    enqueue(USER, line("t2", { state: { ticked: false, counted: null, going: 2, note: "x" } }));
    expect(readQueue(USER, "c-1").map((o) => [o.key, o.at])).toEqual([["line:l-1", "t2"], ["save", "t9"]]);
    expect(queuedCheckIds(USER)).toEqual(["c-1"]);
    expect(queuedCheckIds("someone-else")).toEqual([]);
  });

  it("says so when the phone won't keep it", () => {
    const full = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => enqueue(USER, line("t1"))).toThrow();
    full.mockRestore();
  });
});

describe("sending", () => {
  it("keeps everything with no signal and sends it in order once it is back", async () => {
    enqueue(USER, line("t1"));
    enqueue(USER, save);
    const down = service({ putLine: vi.fn().mockRejectedValue(noSignal()) });
    expect(await flush(USER, down)).toEqual({ waiting: true });
    expect(down.save).not.toHaveBeenCalled();
    expect(readQueue(USER, "c-1")).toHaveLength(2);

    const up = service();
    const sent = [];
    expect(await flush(USER, up, { onSent: (op) => sent.push(op.key) })).toEqual({ waiting: false });
    expect(sent).toEqual(["line:l-1", "save"]);
    expect(readQueue(USER, "c-1")).toEqual([]);
  });

  it("sends a change made while the older one was on its way", async () => {
    enqueue(USER, line("t1"));
    const putLine = vi.fn().mockImplementationOnce(async () => {
      enqueue(USER, line("t2"));
      return "saved";
    }).mockResolvedValue("saved");
    await flush(USER, service({ putLine }));
    expect(putLine.mock.calls.map(([op]) => op.at)).toEqual(["t1", "t2"]);
    expect(readQueue(USER, "c-1")).toEqual([]);
  });

  it("drops what the database refuses, says so, and carries on", async () => {
    enqueue(USER, line("t1"));
    enqueue(USER, save);
    const refused = vi.fn();
    const stub = service({ putLine: vi.fn().mockRejectedValue(Object.assign(new Error("already saved"), { code: "22023" })) });
    await flush(USER, stub, { onRefused: refused });
    expect(refused).toHaveBeenCalledOnce();
    expect(stub.save).toHaveBeenCalledOnce();
    expect(readQueue(USER, "c-1")).toEqual([]);
  });

  it("keeps a photo until it is sent", async () => {
    await putPhoto("p-1", new Blob(["x"]));
    enqueue(USER, { key: "photo:p-1", type: "photo", opportunityId: "o-1", checkId: "c-1", lineId: "l-1", photoId: "p-1", at: "t1" });
    await flush(USER, service({ addPhoto: vi.fn().mockRejectedValue(noSignal()) }));
    expect(await getPhoto("p-1")).not.toBeNull();
    const up = service();
    await flush(USER, up);
    expect(up.addPhoto).toHaveBeenCalledOnce();
    expect(await getPhoto("p-1")).toBeNull();
  });

  it("tells a refusal from a lost signal or a sign-in hiccup", () => {
    expect(isRefusal({ code: "42501" })).toBe(true);
    expect(isRefusal({ statusCode: "413" })).toBe(true);
    expect(isRefusal({ code: "PGRST301" })).toBe(false);
    expect(isRefusal(noSignal())).toBe(false);
  });
});
