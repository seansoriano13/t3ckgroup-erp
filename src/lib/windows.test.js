import { describe, expect, it } from "vitest";
import { arrange } from "./windows";

const record = (id) => ({ id, kind: "record" });
const panel = (id, more) => ({ id, kind: "panel", ...more });
const confirm = (id) => ({ id, kind: "confirm" });
const look = (windows) => {
  const { tucked, over } = arrange(windows);
  return { tucked: [...tucked], over };
};

describe("the window limit (ADR 0068)", () => {
  it("allows one record, one form and one confirmation", () => {
    expect(look([record("r"), panel("f"), confirm("c")])).toEqual({ tucked: [], over: [] });
  });

  it("names each kind that has one too many", () => {
    expect(look([record("a"), record("b")]).over).toEqual(["2 records"]);
    expect(look([record("r"), panel("a"), panel("b")]).over).toEqual(["2 forms or side panels"]);
    expect(look([confirm("a"), confirm("b")]).over).toEqual(["2 confirmations"]);
  });

  it("counts a step in place of the form it belongs to", () => {
    expect(look([record("r"), panel("form"), panel("step", { step: true }), confirm("c")])).toEqual({ tucked: ["form"], over: [] });
    expect(look([panel("form"), panel("one", { step: true }), panel("two", { step: true })])).toEqual({ tucked: ["form", "one"], over: [] });
  });

  it("puts a side panel out of sight while a form is over it, and only then", () => {
    const drawer = panel("drawer", { yields: true });
    expect(look([record("r"), drawer, panel("form")])).toEqual({ tucked: ["drawer"], over: [] });
    expect(look([record("r"), drawer, confirm("c")])).toEqual({ tucked: [], over: [] });
    // A side panel opened over a form is still one too many.
    expect(look([panel("form"), drawer]).over).toEqual(["2 forms or side panels"]);
  });
});
