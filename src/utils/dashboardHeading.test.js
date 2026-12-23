import { describe, expect, it } from "vitest";

import { dashboardHeading } from "./dashboardHeading";

describe("the Dashboard's heading names whose figures it shows", () => {
  it.each([
    ["HR", { is_hr: true }, "Accomplishment Report", "How the whole company's tasks stand"],
    ["HR who is also a head", { isHr: true, isHead: true }, "Accomplishment Report", "How the whole company's tasks stand"],
    ["a head", { is_head: true }, "Accomplishment Report", "How your team's tasks stand"],
    ["a Super Admin", { isSuperAdmin: true }, "Accomplishment Report", "Your own tasks, then how everyone's stand"],
    ["an employee", {}, "Private Workflow", "Your own tasks and deals"],
    ["nobody yet", null, "Private Workflow", "Your own tasks and deals"],
  ])("%s", (_who, user, title, description) => {
    expect(dashboardHeading(user)).toEqual({ title, description });
  });
});
