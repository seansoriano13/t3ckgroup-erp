import { describe, expect, it } from "vitest"
import { psqlFailure } from "../../../scripts/lib/restore.mjs"

describe("a failed database statement", () => {
    it("names the object, never a row", () => {
        expect(psqlFailure(`psql:<stdin>:4: ERROR:  42P07: relation "employees" already exists`).message)
            .toBe('A database statement failed (42P07): relation "employees" already exists.')
        expect(psqlFailure(`ERROR:  42501: permission denied for table employees`).message)
            .toBe("A database statement failed (42501): permission denied for table employees.")
        expect(psqlFailure(`ERROR:  23505: duplicate key value violates unique constraint "x"\nDETAIL:  Key (email)=(someone@example.com) already exists.`).message)
            .toBe("A database statement failed (23505).")
    })
})
