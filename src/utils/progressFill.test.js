import { describe, expect, it } from "vitest";
import { fillStyle, fillStyleFromPercent } from "./progressFill";

describe("progress fill", () => {
  it("clamps to 0..1 and treats bad input as 0", () => {
    expect(fillStyle(0.5).transform).toBe("scaleX(0.5)");
    expect(fillStyle(2).transform).toBe("scaleX(1)");
    expect(fillStyle(-1).transform).toBe("scaleX(0)");
    expect(fillStyle(NaN).transform).toBe("scaleX(0)");
    expect(fillStyle(undefined).transform).toBe("scaleX(0)");
  });
  it("converts percentages", () => {
    expect(fillStyleFromPercent(25).transform).toBe("scaleX(0.25)");
    expect(fillStyleFromPercent(undefined).transform).toBe("scaleX(0)");
  });
});
