import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { ACCREDITATION_DETAIL_FIELDS, ACCREDITATION_STATUSES } from "../../constants/accreditation"
import { callerAddress, parseFileRequest } from "../../../supabase/functions/_shared/accreditationFiles.ts"

const migration = readFileSync("supabase/migrations/20270126100000_1548_accreditation_invite_apply.sql", "utf8")

describe("accreditation constants match the database", () => {
  it("has the same company-detail fields, with the same bank marks", () => {
    const rows = [...migration.matchAll(/\('(\w+)', '([^']+)', (true|false)\)[,;]\r?\n/g)].map(([, key, label, bank]) =>
      bank === "true" ? { key, label, bank: true } : { key, label },
    )
    expect(rows).toEqual(ACCREDITATION_DETAIL_FIELDS)
  })

  it("has the same statuses", () => {
    const list = /status in \(\s*([^)]+)\)/.exec(migration)[1]
    expect([...list.matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual(ACCREDITATION_STATUSES)
  })
})

describe("the accreditation-files request", () => {
  const paperId = "00000000-0000-4000-8000-000000000001"

  it("is read only when it has a token, an action and a paper", () => {
    expect(parseFileRequest({ token: "t", action: "open", paperId })).toEqual({ token: "t", action: "open", paperId, mimeType: null, sizeBytes: null })
    expect(parseFileRequest({ action: "open", paperId })).toBeNull()
    expect(parseFileRequest({ token: "t", action: "delete", paperId })).toBeNull()
    expect(parseFileRequest({ token: "t", action: "open", paperId: "1 or 1=1" })).toBeNull()
    expect(parseFileRequest(null)).toBeNull()
  })

  it("takes the address the caller cannot set", () => {
    expect(callerAddress("9.9.9.9, 203.0.113.7")).toBe("203.0.113.7")
    expect(callerAddress(null)).toBe("unknown")
  })
})
