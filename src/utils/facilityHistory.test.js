import { describe, expect, it } from "vitest";
import { facilityEventText } from "./facilityHistory";
import { floorLabel } from "./facilityStatus";

describe("facility history", () => {
  it("reads in plain words, old to new", () => {
    expect(facilityEventText({ kind: "ticked", detail: { from: "not_yet" } })).toBe("marked it clean");
    expect(facilityEventText({ kind: "unticked" })).toBe("undid the clean mark");
    expect(
      facilityEventText({
        kind: "area_changed",
        detail: { name: { from: "Room A", to: "Room B" }, floor: { from: null, to: 2 }, weekdays: { from: null, to: [1, 3] } },
      }),
    ).toBe('renamed it from "Room A" to "Room B", changed the floor from none to 2nd floor and changed the schedule from Every day to Mon, Wed');
  });

  it("still says something for a kind added later", () => {
    expect(facilityEventText({ kind: "lights_checked" })).toBe("lights checked");
  });

  it("names floors", () => {
    expect([null, 1, 2, 3, 4, 11, 21].map(floorLabel)).toEqual([
      "No floor yet", "1st floor", "2nd floor", "3rd floor", "4th floor", "11th floor", "21st floor",
    ]);
  });
});
