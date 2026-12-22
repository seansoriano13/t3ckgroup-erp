import { describe, expect, it } from "vitest"
import { PLATFORM_ERRORS, unexpectedErrors } from "../../../scripts/lib/restoreCheck.mjs"
import { assertSafeTarget, intoSideTable, parseToc, planRestore, PROD_REF, withoutEmptyTables } from "../../../scripts/lib/restorePlan.mjs"
import { copiesFor, findFiles, signatureMatches } from "../../../scripts/lib/fileRestore.mjs"
import { supabaseKey } from "../../../scripts/lib/fileSources.mjs"

const pooler = (ref) => `postgresql://postgres.${ref}:x@aws-0-region.pooler.supabase.com:5432/postgres`

describe("assertSafeTarget", () => {
    it("allows this computer, and another project only by name", () => {
        expect(() => assertSafeTarget("postgresql://postgres:x@127.0.0.1:54322/postgres")).not.toThrow()
        expect(() => assertSafeTarget(pooler("abc"))).toThrow(/Refused/)
        expect(() => assertSafeTarget(pooler("abc"), { intoProject: "other" })).toThrow(/Refused/)
        expect(() => assertSafeTarget("https://abc.supabase.co", { intoProject: "abc" })).not.toThrow()
    })

    it("needs prod named twice", () => {
        expect(() => assertSafeTarget(pooler(PROD_REF), { intoProject: PROD_REF })).toThrow(/PROD/)
        expect(() => assertSafeTarget(pooler(PROD_REF), { intoProject: PROD_REF, thisIsProd: true })).not.toThrow()
    })
})

describe("planRestore", () => {
    const lines = [
        "1; 0 0 SCHEMA - archive_quota postgres",
        "2; 0 0 EXTENSION - btree_gist ",
        "3; 0 0 COMMENT - EXTENSION btree_gist ",
        "4; 1259 1 TABLE public employees postgres",
        "5; 0 1 TABLE DATA public employees postgres",
        "6; 1259 2 TABLE auth users supabase_auth_admin",
        "7; 0 2 TABLE DATA auth users supabase_auth_admin",
        "8; 0 3 TABLE DATA auth schema_migrations supabase_auth_admin",
        "9; 0 4 TABLE DATA vault secrets supabase_admin",
        "10; 0 5 TABLE DATA cron job supabase_admin",
        "11; 2620 6 TRIGGER auth users on_app_user supabase_auth_admin",
        "12; 2620 7 TRIGGER storage objects platform_trigger supabase_storage_admin",
        "13; 3256 8 POLICY storage objects Readers may see it postgres",
        "14; 826 9 DEFAULT ACL public DEFAULT PRIVILEGES FOR TABLES supabase_admin",
        "15; 826 10 DEFAULT ACL public DEFAULT PRIVILEGES FOR TABLES postgres",
        "16; 0 0 ACL storage TABLE objects supabase_storage_admin",
        "17; 0 0 ACL public TABLE employees postgres",
        "18; 0 11 TABLE DATA auth newer_thing supabase_auth_admin",
        "19; 0 0 ACL - SCHEMA cron supabase_admin",
    ]
    const target = {
        role: "postgres",
        schemas: new Set(["public", "auth", "storage"]),
        tables: new Set(["auth.users", "auth.schema_migrations"]),
        extensions: new Set(),
        triggers: new Set(["storage.objects.platform_trigger"]),
        policies: new Set(),
        eventTriggers: new Set(),
        publications: new Set(),
    }

    it("takes the app's objects whole, and only rows and additions from the platform's schemas", () => {
        const plan = planRestore(parseToc(lines.join("\n")), target)
        expect(plan.keep.map((line) => Number(line.split(";")[0]))).toEqual([1, 2, 4, 5, 11, 13, 15, 17])
        expect(plan.data.map((line) => Number(line.split(";")[0]))).toEqual([7])
        expect(plan.ownSchemas).toEqual(["public", "archive_quota"])
        expect([...plan.leftOut.keys()]).toEqual(["auth.schema_migrations", "vault.secrets", "cron.job", "auth.newer_thing"])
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

describe("withoutEmptyTables", () => {
    it("drops only the COPY blocks with no rows", () => {
        const empty = "COPY auth.a (x) FROM stdin;\n\\.\n"
        const full = "COPY auth.b (x) FROM stdin;\n1\n\\.\n"
        expect(withoutEmptyTables(empty + full).trim()).toBe(full.trim())
    })
})

describe("intoSideTable", () => {
    it("points the rows at the recovery schema", () => {
        const sql = "SET row_security = off;\nCOPY public.employees (id) FROM stdin;\n1\n\\.\nSELECT pg_catalog.setval('public.x', 1, true);\n"
        const side = intoSideTable(sql, "public", "employees")
        expect(side).toContain("COPY recovery.employees (id) FROM stdin;")
        expect(side).not.toContain("setval")
        expect(() => intoSideTable(sql, "public", "other")).toThrow(/no rows/)
    })
})

describe("signatureMatches", () => {
    const bytes = (text) => Buffer.from(text, "latin1")
    it("judges by the type, then by the name", () => {
        expect(signatureMatches(bytes("\xff\xd8\xff\xe0"), "image/jpeg")).toBe(true)
        expect(signatureMatches(bytes("<html>"), "image/png")).toBe(false)
        expect(signatureMatches(bytes("%PDF-1.7"), "application/octet-stream", "a/b.pdf")).toBe(true)
        expect(signatureMatches(bytes("plain"), "text/plain")).toBeNull()
    })
})

describe("finding a stored file", () => {
    const place = { bucket: "b", path: "p/file.png" }
    const exact = supabaseKey("b", "p/file.png", "e2")
    const copies = {
        stored: new Map([["old", new Date(1)], [exact, new Date(2)]]),
        index: {
            files: {
                old: { source: "supabase", places: [place] },
                [exact]: { source: "supabase", places: [place] },
                notStored: { source: "supabase", places: [place] },
                linked: { source: "cloudinary", places: [{ table: "t", column: "c", row: { id: 7 }, link: "x" }] },
            },
        },
    }

    it("gives the stored versions newest first, never one that was not copied", () => {
        expect(findFiles(copies, place).map((f) => f.key)).toEqual([exact, "old"])
    })

    it("takes the version the database lists, else the newest of that path", () => {
        const object = { bucket: "b", path: "p/file.png", etag: "e2" }
        expect(copiesFor(copies, [object])[0].file.key).toBe(exact)
        expect(copiesFor(copies, [{ ...object, etag: "after an upload" }])[0].file.key).toBe(exact)
        expect(copiesFor(copies, [{ ...object, path: "gone" }])[0].file).toBeUndefined()
    })
})
