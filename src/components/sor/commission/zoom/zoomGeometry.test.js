import { describe, expect, it } from "vitest";
import { fitting, fittingOrCut, labelPlace, roomy, zoomFrame } from "./zoomGeometry";

const laid = (...sizes) => {
  let at = 0;
  return sizes.map((size, i) => ({ id: String(i), from: at, to: (at += size) }));
};
const sizesOf = (pieces) => pieces.map((p) => p.to - p.from);

describe("roomy", () => {
  it("lifts a piece too small for a finger and takes it from the big ones, in the same order", () => {
    const pieces = roomy(laid(0.6, 0.38, 0.02));
    const [a, b, c] = sizesOf(pieces);
    expect(c).toBeCloseTo(0.11);
    expect(a).toBeGreaterThan(b);
    expect(a + b + c).toBeCloseTo(1);
    expect(pieces.at(-1).to).toBeCloseTo(1);
  });

  it("leaves pieces that are big enough, or a single one, as they are", () => {
    expect(sizesOf(roomy(laid(0.5, 0.3, 0.2)))).toEqual(sizesOf(laid(0.5, 0.3, 0.2)));
    expect(roomy(laid(1))).toEqual(laid(1));
  });

  it("still fits when there are more pieces than fingers fit", () => {
    const pieces = roomy(laid(0.45, ...Array(11).fill(0.05)));
    expect(pieces.at(-1).to).toBeCloseTo(1);
    expect(Math.min(...sizesOf(pieces))).toBeGreaterThan(0.05);
  });
});

describe("zoomFrame", () => {
  const levels = [
    { pieces: laid(0.2, 0.01, 0.79).map((p, i) => ({ ...p, on: i === 1 })) },
    { pieces: laid(0.5, 0.5).map((p, i) => ({ ...p, on: i === 0 })) },
  ];
  const on = (frame) => frame.find((b) => b.level === 0 && b.piece.on);

  it("shows one level when it rests", () => {
    expect(zoomFrame(levels, 0).map((b) => [b.level, b.top, b.height])).toEqual([[0, 0, 0.2], [0, 0.2, expect.closeTo(0.01)], [0, expect.closeTo(0.21), expect.closeTo(0.79)]]);
    expect(zoomFrame(levels, 1).map((b) => b.level)).toEqual([1, 1]);
  });

  it("grows the bright piece until it fills the space, with its own level inside it", () => {
    const halfway = zoomFrame(levels, 0.5);
    expect(on(halfway).height).toBeCloseTo(0.1);
    const nearly = zoomFrame(levels, 0.999);
    expect(on(nearly).height).toBeGreaterThan(0.98);
    expect(on(nearly).top).toBeCloseTo(0, 1);
    const inside = nearly.filter((b) => b.level === 1);
    expect(inside.map((b) => b.opacity)).toEqual([1, 1]);
    expect(inside.reduce((sum, b) => sum + b.height, 0)).toBeCloseTo(on(nearly).height);
    expect(zoomFrame(levels, 0.2).filter((b) => b.level === 1).every((b) => b.opacity === 0)).toBe(true);
  });
});

describe("words on the wide layout", () => {
  it("sit inside one slice, or say there is none", () => {
    const slices = laid(0.1, 0.4, 0.5).map((s, i) => ({ ...s, on: i === 1 }));
    expect(labelPlace(slices, 100, 30)).toEqual({ y: 10, bright: true });
    expect(labelPlace(slices, 100, 5)).toEqual({ y: 0, bright: false });
    expect(labelPlace(slices, 40, 30)).toBeNull();
  });

  it("get shorter until they fit", () => {
    expect(fitting(["Finance & Accounting", "Finance"], 80, 13)).toBe("Finance");
    expect(fitting(["Finance"], 20, 13)).toBeNull();
  });
});

it("cuts a name off where nothing shorter fits", () => {
  expect(fittingOrCut(["Supporting Sales", "Support"], 100, 13)).toBe("Support");
  expect(fittingOrCut(["Supporting Sales"], 102, 13)).toBe("Supporting Sa…");
});
