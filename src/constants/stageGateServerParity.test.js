import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { CONDITION_KINDS } from "./stageGate";

// The guard is replaced in full by later migrations, so check the latest one that defines it.
const DIR = "supabase/migrations";
const MIGRATION = readdirSync(DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(`${DIR}/${name}`, "utf8"))
  .filter((sql) => sql.includes("function public.sor_guard_stage_move"))
  .at(-1);

// The database repeats the browser's gate checks (#832). A Condition kind the browser knows but the
// database does not would let a direct update skip that gate, so every kind must be named in the SQL.
describe("stage gate: database and browser agree on Condition kinds (#832)", () => {
  for (const kind of Object.values(CONDITION_KINDS)) {
    it(`the database handles the "${kind}" kind`, () => {
      expect(MIGRATION).toContain(`'${kind}'`);
    });
  }
});
