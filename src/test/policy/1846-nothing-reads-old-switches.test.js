/**
 * #1846 (spec #1830): no rule or function anywhere in the database reads an old
 * access switch. They ask the access engine (ADR 0064).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { clientFor, ensureCastLoaded } from "./support/cast.js";
import { switchReaders } from "./support/switchReaders.js";
import { sql } from "./support/stack.js";

// Only the engine itself and names that are not reads. A new entry here needs a reason.
const ALLOWED = [
  // The engine: it keeps the old switches filled from the Access Groups (ADR 0064).
  "_access_switches",
  "_access_sync",
  "access_create_employee",
  // The engine's guards on writing those columns.
  "prevent_role_escalation",
  "prevent_privileged_flags_on_insert",
  // Not reads: each selects is_super_admin() as a column of that name and uses it.
  "sor_locked_summaries",
  "sor_logs_for_sors",
  "sor_my_sors_facets",
  "sor_put_away_among",
  "sor_readable_log_sor_ids",
  "sor_readable_visit_ids",
  "sor_visible_visit_ids",
];

beforeAll(async () => {
  await ensureCastLoaded();
});

describe("nothing in the database reads an old switch", () => {
  it("names no function, policy or view", async () => {
    const readers = (await switchReaders({ allow: ALLOWED })).map(
      (r) => `${r.kind} ${r.name}: ${r.columns.join(", ")}`,
    );
    expect(readers.sort()).toEqual([]);
  });
});

describe("commission settings are still written only by a Super Admin", () => {
  const add = async (who) =>
    (await clientFor(who))
      .from("commission_departments")
      .insert({ key: `1846-${who}`, name: `1846 ${who}` })
      .select("id");

  afterAll(async () => {
    await sql().query(
      "delete from public.commission_departments where name like '1846 %'",
    );
  });

  it("lets a Super Admin add one and refuses HR and an ordinary person", async () => {
    expect((await add("superAdmin")).error).toBeNull();
    for (const who of ["hr", "ordinary"])
      expect((await add(who)).error?.code, who).toBe("42501");
  });
});
