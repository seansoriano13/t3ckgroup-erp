// @vitest-environment node
import { describe, expect, it } from "vitest"
import { countMismatches, parseRestoreErrors, unexpectedErrors, PLATFORM_ERRORS } from "../../../scripts/lib/restoreCheck.mjs"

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

describe("PLATFORM_ERRORS", () => {
    const hidden = (command) => unexpectedErrors([{ entry: "x", message: "m", command }], PLATFORM_ERRORS).length === 0

    it("passes over Supabase's own parts only", () => {
        expect(hidden("ALTER TYPE realtime.action OWNER TO supabase_realtime_admin;")).toBe(true)
        expect(hidden("GRANT USAGE ON SCHEMA realtime TO postgres WITH GRANT OPTION;")).toBe(true)
        expect(hidden("REVOKE ALL ON FUNCTION net.http_get(url text) FROM PUBLIC;")).toBe(true)
        expect(hidden("ALTER PUBLICATION supabase_realtime_messages_publication OWNER TO supabase_admin;")).toBe(true)
    })

    it("keeps every error on the app's objects", () => {
        expect(hidden("ALTER TABLE public.employees OWNER TO supabase_realtime_admin;")).toBe(false)
        expect(hidden("ALTER FUNCTION public.f(a realtime.action) OWNER TO postgres;")).toBe(false)
        expect(hidden("GRANT ALL ON TABLE public.employees TO supabase_functions_admin;")).toBe(false)
        expect(hidden("ALTER PUBLICATION supabase_realtime OWNER TO postgres;")).toBe(false)
        expect(hidden("CREATE EVENT TRIGGER ensure_rls ON ddl_command_end")).toBe(false)
        expect(hidden(undefined)).toBe(false)
    })
})
