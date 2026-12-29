import { describe, expect, it } from "vitest";

import { nothingWentWrong, similarReasons, similarTiming } from "./similarContracts";

describe("similar finished contracts, in words (#1991)", () => {
  it("says why, without repeating a word a product already names", () => {
    expect(similarReasons({ client: true, products: ["Vantorak tripod"], words: ["vantorak", "winch"], sale_type: "Government", size: true })).toEqual([
      "Same client",
      "Same product: Vantorak tripod",
      "Same words: winch",
      "Same sale type: Government",
      "Similar size",
    ]);
    expect(similarReasons({})).toEqual([]);
  });

  it("says how long it took against its deadline", () => {
    expect(similarTiming({ done_on: "2025-03-04", days_taken: 53, days_late: 3 })).toBe("Delivered 53 days after award, 3 days after the deadline.");
    expect(similarTiming({ done_on: "2025-03-04", days_taken: null, days_late: -1 })).toBe("Delivered 1 day before the deadline.");
    expect(similarTiming({ done_on: "2025-03-04", days_taken: 10, days_late: null })).toBe("Delivered 10 days after award, no deadline recorded.");
    expect(similarTiming({ done_on: null })).toBe("No delivery day recorded.");
  });

  it("says nothing went wrong only when the viewer was told about both", () => {
    expect(nothingWentWrong({ came_back: [], missing: [] })).toBe(true);
    expect(nothingWentWrong({ came_back: [], missing: null })).toBe(false);
  });
});
