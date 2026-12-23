import { describe, expect, it } from "vitest";
import { MIN_CROP, PLAIN_EDIT, flipEdit, isPlainEdit, moveCrop, resizeCrop, shapeCrop, turnEdit, turnedSize } from "./pictureEdit";

const close = (got, want) => Object.entries(want).forEach(([k, v]) => expect(got[k], k).toBeCloseTo(v, 6));
const crop = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
const edit = { rotate: 0, flipH: false, flipV: false, crop };

/** Where a point of the untouched picture ends up: turned, then flipped. In parts of each side. */
const place = ({ rotate, flipH, flipV }, [x, y]) => {
  const turned = { 0: [x, y], 90: [1 - y, x], 180: [1 - x, 1 - y], 270: [y, 1 - x] }[rotate];
  return [flipH ? 1 - turned[0] : turned[0], flipV ? 1 - turned[1] : turned[1]];
};
const inside = ({ x, y, w, h }, [px, py]) => px >= x - 1e-9 && px <= x + w + 1e-9 && py >= y - 1e-9 && py <= y + h + 1e-9;

describe("turning and flipping", () => {
  it("keeps the crop on the same part of the picture, whatever the order", () => {
    // Two corners of the crop, on the untouched picture.
    const marks = [[0.1, 0.2], [0.4, 0.6]];
    const steps = [(e) => turnEdit(e, 1), (e) => flipEdit(e, "h"), (e) => turnEdit(e, 1), (e) => flipEdit(e, "v"), (e) => turnEdit(e, -1), (e) => turnEdit(e, -1), (e) => turnEdit(e, -1)];
    let now = edit;
    for (const step of steps) {
      const before = now;
      now = step(now);
      for (const mark of marks) expect(inside(now.crop, place(now, mark))).toBe(true);
      expect(now.crop.w * now.crop.h).toBeCloseTo(before.crop.w * before.crop.h, 6);
    }
  });

  it("turns what is seen: a flipped picture turned right moves its top left corner to the top right", () => {
    const flipped = flipEdit(PLAIN_EDIT, "h");
    const seenTopLeft = [1, 0]; // the untouched picture's top right shows at the top left
    expect(place(flipped, seenTopLeft)).toEqual([0, 0]);
    expect(place(turnEdit(flipped, 1), seenTopLeft)).toEqual([1, 0]);
  });

  it("comes back to plain after four turns or two flips", () => {
    let turned = PLAIN_EDIT;
    for (let i = 0; i < 4; i += 1) turned = turnEdit(turned, 1);
    expect(isPlainEdit(turned)).toBe(true);
    expect(isPlainEdit(flipEdit(flipEdit(PLAIN_EDIT, "v"), "v"))).toBe(true);
    expect(isPlainEdit(turnEdit(PLAIN_EDIT, -1))).toBe(false);
    expect(turnedSize(300, 200, 270)).toEqual({ width: 200, height: 300 });
  });
});

describe("the crop", () => {
  it("moves but never leaves the picture", () => {
    close(moveCrop(crop, 0.1, 0.1), { x: 0.2, y: 0.3, w: 0.3, h: 0.4 });
    close(moveCrop(crop, 5, -5), { x: 0.7, y: 0 });
  });

  it("resizes freely from a side or a corner, down to the smallest size", () => {
    close(resizeCrop(crop, "se", 0.1, 0.1), { x: 0.1, y: 0.2, w: 0.4, h: 0.5 });
    close(resizeCrop(crop, "nw", -0.1, -0.1), { x: 0, y: 0.1, w: 0.4, h: 0.5 });
    close(resizeCrop(crop, "e", 9, 9), { x: 0.1, y: 0.2, w: 0.9, h: 0.4 });
    close(resizeCrop(crop, "w", 9, 0), { x: 0.4 - MIN_CROP, w: MIN_CROP });
  });

  it("keeps a picked shape and the opposite corner, and stays inside, for every handle", () => {
    const start = { x: 0.3, y: 0.3, w: 0.4, h: 0.2 };
    for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
      for (const [dx, dy] of [[0.05, 0.05], [-0.05, -0.05], [3, 3], [-3, -3], [3, -3]]) {
        const got = resizeCrop(start, handle, dx, dy, 2);
        expect(got.w / got.h).toBeCloseTo(2, 6);
        expect(got.x).toBeGreaterThanOrEqual(-1e-9);
        expect(got.y).toBeGreaterThanOrEqual(-1e-9);
        expect(got.x + got.w).toBeLessThanOrEqual(1 + 1e-9);
        expect(got.y + got.h).toBeLessThanOrEqual(1 + 1e-9);
        if (handle.includes("w")) expect(got.x + got.w).toBeCloseTo(0.7, 6);
        else expect(got.x).toBeCloseTo(0.3, 6);
      }
    }
  });

  it("takes the largest crop of a shape around the same middle", () => {
    close(shapeCrop({ x: 0.5, y: 0.2, w: 0.2, h: 0.2 }, 0.5), { x: 0.35, y: 0, w: 0.5, h: 1 });
    close(shapeCrop({ x: 0, y: 0, w: 1, h: 1 }, 4), { x: 0, y: 0.375, w: 1, h: 0.25 });
  });
});
