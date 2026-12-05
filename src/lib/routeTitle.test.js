import { describe, it, expect } from "vitest";
import { routeTitle, routeLabel } from "./routeTitle";

describe("routeTitle", () => {
  it("titles routes distinctly", () => {
    expect(routeTitle("/bug-reports")).toContain("Bug Reports · T3CKGROUP ERP");
    expect(routeTitle("/sors/commission")).toContain("Commission");
    expect(routeTitle("/approvals/ipas")).toContain("IPAS Sign-offs · T3CKGROUP ERP");
    expect(routeTitle("/finance/opex/S00001")).toContain("OPEX · T3CKGROUP ERP");
    expect(routeTitle("/nope")).toContain("Page not found");
    expect(routeTitle("/")).toContain("Dashboard");
    expect(routeTitle("/offsets")).toContain("My Requests · T3CKGROUP ERP");
    expect(routeTitle("/hr/offsets")).toContain("Time Off & Overtime · T3CKGROUP ERP");
    expect(routeTitle("/approvals/leaves")).toContain("Time Off & Overtime · T3CKGROUP ERP");
    expect(routeTitle("/purchasing/transmittals/abc")).toContain("Transmittals · T3CKGROUP ERP");
    expect(routeTitle("/purchasing/packing-lists")).toContain("Packing Lists · T3CKGROUP ERP");
  });
});

describe("routeLabel", () => {
  it("gives plain employees My Bug Reports, like the page title", () => {
    expect(routeLabel("/bug-reports")).toBe("Bug Reports");
    expect(routeLabel("/bug-reports", { bugReportReader: false })).toBe("My Bug Reports");
  });
});
