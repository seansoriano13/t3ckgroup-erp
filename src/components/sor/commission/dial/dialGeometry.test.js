import { describe, expect, it } from "vitest";
import { dialHit, layoutDial, leaderPath, mixFrames, placeLabels, pointAt, scaleMarks, scaleSteps, textArc } from "./dialGeometry";

const part = (id, amount, percent = 0) => ({ id, amount, percent });
const DIAL = {
  amount: 100,
  departments: [
    { key: "a", amount: 50, percent: 50, parts: [part("a/1", 30), part("a/2", 20)] },
    { key: "b", amount: 49, percent: 49, parts: [part("b/1", 49)] },
    { key: "c", amount: 1, percent: 1, parts: [part("c/1", 1)] },
  ],
};
/** What is under the angle `a` at the share `r` of the radius. */
const at = (frame, r, a) => dialHit(frame, ...((p) => [p[0], p[1]])(pointAt(0, r, a)));

describe("layoutDial", () => {
  it("gives every department and part its share of the circle, in order", () => {
    const frame = layoutDial(DIAL, null, 36);
    expect(frame.departments.a).toEqual([36, 216]);
    expect(frame.parts["a/1"]).toEqual([36, 144]);
    expect(frame.parts["a/2"]).toEqual([144, 216]);
    expect(frame.departments.c[1]).toBeCloseTo(396);
  });

  it("spreads an opened department over the full circle and folds the others away", () => {
    const frame = layoutDial(DIAL, "b", 36);
    expect(frame.parts["b/1"]).toEqual([0, 360]);
    expect(frame.parts["a/1"]).toEqual([0, 0]);
    expect(frame.parts["c/1"]).toEqual([360, 360]);
    expect(frame.scale).toBe(49);
  });

  it("goes by the percentages when there are no amounts", () => {
    const masked = { amount: null, departments: [{ key: "a", amount: null, percent: 75, parts: [part("a/1", null, 100)] }, { key: "b", amount: null, percent: 25, parts: [part("b/1", null, 100)] }] };
    expect(layoutDial(masked).departments).toEqual({ a: [0, 270], b: [270, 360] });
  });
});

describe("mixFrames", () => {
  it("starts a part that is new from nothing, and ends exactly on the target", () => {
    const target = layoutDial(DIAL);
    const from = layoutDial({ amount: 50, departments: [DIAL.departments[0]] });
    expect(mixFrames(from, target, 0).parts["b/1"]).toEqual([180, 180]);
    expect(mixFrames(from, target, 1)).toBe(target);
  });
});

describe("dialHit", () => {
  const frame = layoutDial(DIAL);
  it("tells the centre, a department and a part apart", () => {
    expect(at(frame, 0.1, 10)).toEqual({ type: "centre" });
    expect(at(frame, 0.55, 90)).toEqual({ type: "department", key: "a" });
    expect(at(frame, 0.7, 150)).toEqual({ type: "part", id: "a/2" });
    expect(at(frame, 0.97, 90)).toBeNull();
  });

  it("catches a thin part from just beside it", () => {
    const [start] = frame.parts["c/1"];
    expect(at(frame, 0.7, start - 0.8)).toEqual({ type: "part", id: "c/1" });
    expect(at(frame, 0.7, start - 3)).toEqual({ type: "part", id: "b/1" });
  });

  it("does not find what is folded away", () => {
    expect(at(layoutDial(DIAL, "b"), 0.7, 0.1)).toEqual({ type: "part", id: "b/1" });
  });
});

describe("the scale", () => {
  it("uses round steps, and none without an amount", () => {
    expect(scaleSteps(8214.29)).toEqual({ major: 2000, minor: 200 });
    expect(scaleSteps(0)).toBeNull();
    expect(scaleMarks(100, 100, layoutDial(DIAL), 9000).numbers.map((n) => n.value)).toEqual([2000, 4000, 6000, 8000]);
  });

  it("leaves out a last number that would run into the zero", () => {
    expect(scaleMarks(100, 100, layoutDial(DIAL), 8214.29).numbers.map((n) => n.value)).toEqual([2000, 4000, 6000]);
  });
});

it("turns words round on the lower half, so none is upside down", () => {
  expect(textArc(100, 50, [10, 50])).toMatch(/ 0 0 1 /);
  expect(textArc(100, 50, [130, 200])).toMatch(/ 0 0 0 /);
});

it("keeps labels apart and inside their space", () => {
  const items = [0, 1, 2].map((i) => ({ i, span: [10 + i * 4, 14 + i * 4] }));
  const placed = placeLabels(items, { cy: 200, R: 180, top: 20, bottom: 380, gap: 50 }).sort((a, b) => a.y - b.y);
  expect(placed.every((p) => p.right && p.y >= 20 && p.y <= 380)).toBe(true);
  expect(placed[1].y - placed[0].y).toBeGreaterThanOrEqual(50);
  expect(placed[2].y - placed[1].y).toBeGreaterThanOrEqual(50);
});

it("ends a hairline at its figure, on either side", () => {
  for (const [ex, angle] of [[500, 80], [-100, 280], [500, 170], [-100, 190]]) {
    const { d, dot } = leaderPath({ cx: 200, cy: 200, R: 150, from: 120, angle, to: [ex, 60] });
    expect(d).toMatch(new RegExp(`60H${ex}$`));
    expect(d).not.toContain("NaN");
    expect(Math.hypot(dot[0] - 200, dot[1] - 200)).toBeCloseTo(120, 0);
  }
});
