import { beforeEach, describe, expect, it } from "vitest";

import { accessService } from "./accessService";
import { db } from "@/test/db/store";
import { makeEmployee } from "@/test/factories";

const RETAIL = "00000000-0000-4000-8000-0000000000a1";
const FINANCE = "00000000-0000-4000-8000-0000000000a2";

describe("accessService.getLog", () => {
  let ana;
  const line = (day, fields) =>
    db.seed("access_log", { actor_id: null, created_at: `2027-01-${day}T08:00:00.000Z`, ...fields });
  const member = (day, group_id, action) => line(day, { employee_id: ana.id, group_id, group_name: "G", action });
  const changed = (day, group_id, detail) =>
    line(day, { employee_id: null, group_id, group_name: "G", action: "group_rights_changed", detail });

  beforeEach(() => {
    ana = makeEmployee({ name: "Ana Reyes" });
  });

  it("shows a person what their groups started or stopped giving while they were in them", async () => {
    changed("01", RETAIL, "before they joined");
    member("02", RETAIL, "added");
    changed("03", RETAIL, "while in");
    changed("04", FINANCE, "a group they were never in");
    member("05", RETAIL, "removed");
    changed("06", RETAIL, "after they left");
    member("07", RETAIL, "added");
    changed("08", RETAIL, "back in");

    const log = await accessService.getLog({ employeeId: ana.id });

    expect(log.map((e) => e.detail ?? e.action)).toEqual(["back in", "added", "removed", "while in", "added"]);
  });

  it("keeps the newest lines of the two together", async () => {
    member("02", RETAIL, "added");
    changed("03", RETAIL, "while in");

    const log = await accessService.getLog({ employeeId: ana.id, limit: 1 });

    expect(log.map((e) => e.detail)).toEqual(["while in"]);
  });
});
