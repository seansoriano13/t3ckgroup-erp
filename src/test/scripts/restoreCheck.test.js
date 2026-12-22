// @vitest-environment node
import { describe, expect, it } from "vitest"
import { countMismatches, parseRestoreErrors, unexpectedErrors } from "../../../scripts/lib/restoreCheck.mjs"

describe("restore check rules", () => {
  const stderr = [
    "pg_restore: while PROCESSING TOC:",
    "pg_restore: from TOC entry 12; 3079 16384 EXTENSION - pg_cron ",
    "pg_restore: error: could not execute query: ERROR:  nope",
    "pg_restore: from TOC entry 40; 0 16400 TABLE DATA public employees postgres",
    "pg_restore: error: COPY failed: made-up row text",
  ].join("\n")

  it("reports each error by object, and only a named one is allowed", () => {
    const errors = parseRestoreErrors(stderr)
    expect(errors.map((e) => e.entry)).toEqual(["EXTENSION -", "TABLE DATA public employees"])
    const allowed = [{ entry: /^EXTENSION/, message: /nope/, why: "test" }]
    expect(unexpectedErrors(errors, allowed).map((e) => e.entry)).toEqual(["TABLE DATA public employees"])
  })

  it("finds a missing table and a different count", () => {
    const expected = [{ name: "public.a", rows: 2 }, { name: "public.b", rows: 0 }]
    expect(countMismatches(expected, new Map([["public.a", 1]]))).toEqual([
      "public.a: row count differs (2 dumped, 1 restored)",
      "public.b: missing from the restore",
    ])
  })
})
