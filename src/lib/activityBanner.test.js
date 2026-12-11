import { describe, it, expect } from "vitest";
import { activityBannerState } from "./activityBanner";

const MIN = 60_000;
const base = Date.parse("2026-12-14T02:00:00Z"); // 10:00 Manila
const act = (day_id, startMin, lenMin = 30, extra = {}) => ({
  day_id,
  request_id: day_id,
  purpose: `Purpose ${day_id}`,
  starts_at: new Date(base + startMin * MIN).toISOString(),
  ends_at: new Date(base + (startMin + lenMin) * MIN).toISOString(),
  ...extra,
});
const at = (min) => base + min * MIN;

describe("activityBannerState", () => {
  it("shows nothing with no Activities", () => {
    expect(activityBannerState(at(0), [], [])).toBeNull();
  });

  it("shows nothing before the 15 minutes begin", () => {
    expect(activityBannerState(at(0), [act("a", 16)], [])).toBeNull();
  });

  it("counts down from 15 minutes before the start", () => {
    expect(activityBannerState(at(1), [act("a", 16)], [])).toMatchObject({ kind: "soon", minutes: 15 });
    expect(activityBannerState(at(10), [act("a", 16)], [])).toMatchObject({ kind: "soon", minutes: 6 });
    expect(activityBannerState(at(15.5), [act("a", 16)], [])).toMatchObject({ kind: "soon", minutes: 1 });
  });

  it("is happening now from the start to the end", () => {
    expect(activityBannerState(at(16), [act("a", 16)], [])).toMatchObject({ kind: "now", minutes: null });
    expect(activityBannerState(at(45), [act("a", 16)], [])).toMatchObject({ kind: "now" });
  });

  it("is gone after the end when nothing else is later", () => {
    expect(activityBannerState(at(46), [act("a", 16)], [])).toBeNull();
  });

  it("says Next at after one ends, until the next one's 15 minutes begin", () => {
    const list = [act("a", 0), act("b", 120)];
    expect(activityBannerState(at(31), list, [])).toMatchObject({ kind: "next", activity: { day_id: "b" } });
    expect(activityBannerState(at(104), list, [])).toMatchObject({ kind: "next" });
    expect(activityBannerState(at(105), list, [])).toMatchObject({ kind: "soon", minutes: 15, activity: { day_id: "b" } });
  });

  it("does not say Next at before anything has ended", () => {
    expect(activityBannerState(at(-60), [act("b", 120)], [])).toBeNull();
  });

  it("shows the soonest of several at once, with +N more", () => {
    const list = [act("late", 5), act("early", 0), act("same", 0, 45)];
    const s = activityBannerState(at(2), list, []);
    expect(s).toMatchObject({ kind: "now", activity: { day_id: "early" }, more: 2 });
  });

  it("a dismissed Activity is hidden and the next one shows", () => {
    const list = [act("a", 0), act("b", 5)];
    expect(activityBannerState(at(2), list, ["a"])).toMatchObject({ activity: { day_id: "b" }, more: 0 });
    expect(activityBannerState(at(2), list, ["a", "b"])).toBeNull();
  });

  it("a dismissed Activity that ended still lets Next at show", () => {
    const list = [act("a", 0), act("b", 120)];
    expect(activityBannerState(at(31), list, ["a"])).toMatchObject({ kind: "next", activity: { day_id: "b" } });
  });
});
