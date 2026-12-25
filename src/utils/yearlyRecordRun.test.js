import { describe, expect, it, vi } from "vitest"
import { handleYearlyRecord, makeNextFile } from "../../supabase/functions/_shared/yearlyRecordRun.ts"

// #1847: what the yearly-record function lets through. The database's own checks are the policy tier's.

const post = (body, authorization = "Bearer user-token") =>
  new Request("http://x.test/", { method: "POST", headers: { Authorization: authorization }, body: JSON.stringify(body) })

const deps = ({ superAdmin = true, download } = {}) => {
  const signed = vi.fn(async (path) => ({ data: { signedUrl: `http://kong:8000/storage/v1/object/sign/yearly-records/${path}?token=t` } }))
  return {
    isItself: (authorization) => authorization === "Bearer service-key",
    admin: { rpc: vi.fn(async () => ({ data: [] })), storage: { from: () => ({ createSignedUrl: signed }) } },
    caller: () => ({
      rpc: vi.fn(async (fn) => (fn === "is_super_admin" ? { data: superAdmin } : download)),
    }),
    background: vi.fn(),
    next: vi.fn(),
    signed,
  }
}

describe("the yearly-record function", () => {
  it("makes files for a Super Admin or for itself, and nobody else", async () => {
    const refused = deps({ superAdmin: false })
    expect((await handleYearlyRecord(post({ action: "run", runId: "r1" }), refused)).status).toBe(403)
    expect(refused.background).not.toHaveBeenCalled()

    const own = deps({ superAdmin: false })
    expect((await handleYearlyRecord(post({ action: "run", runId: "r1" }, "Bearer service-key"), own)).status).toBe(202)
    expect(own.background).toHaveBeenCalled()

    const admin = deps()
    expect((await handleYearlyRecord(post({ action: "run", runId: "r1" }), admin)).status).toBe(202)
  })

  it("answers links that expire, only for the files the database gave", async () => {
    const d = deps({ download: { data: [{ year: 2026, name: "SORs", path: "r1/sors.xlsx" }] } })
    const res = await handleYearlyRecord(post({ action: "download", runId: "r1" }), d)

    expect(await res.json()).toEqual({
      files: [{ name: "yearly-record-2026-SORs.xlsx", path: "/storage/v1/object/sign/yearly-records/r1/sors.xlsx?token=t" }],
    })
    expect(d.signed).toHaveBeenCalledWith("r1/sors.xlsx", 600, { download: "yearly-record-2026-SORs.xlsx" })
  })

  it("keeps a zip of PDFs named as a zip", async () => {
    const d = deps({ download: { data: [{ year: 2026, name: "IPAS PDFs", path: "r1/pdf_ipas_1.zip" }] } })
    const res = await handleYearlyRecord(post({ action: "download", runId: "r1" }), d)

    expect((await res.json()).files[0].name).toBe("yearly-record-2026-IPAS PDFs.zip")
  })

  it("signs nothing when the database refuses", async () => {
    const d = deps({ download: { error: { code: "42501", message: "Only Super Admins can download a yearly record." } } })
    const res = await handleYearlyRecord(post({ action: "download", runId: "r1" }), d)

    expect(res.status).toBe(403)
    expect(d.signed).not.toHaveBeenCalled()
  })
})

/** A table with no rows, however it is asked. */
const emptyTable = () => {
  const query = new Proxy({}, { get: (_, key) => (key === "then" ? (answer) => answer({ data: [], error: null }) : () => query) })
  return query
}

describe("making a file", () => {
  it("removes the upload when the run stopped meanwhile", async () => {
    const remove = vi.fn(async () => ({ error: null }))
    const answers = { yearly_record_claim: [{ file_id: "f1", module: "tasks", year: 2026 }], yearly_record_file_done: null }
    const admin = {
      from: emptyTable,
      rpc: vi.fn(async (fn) => ({ data: answers[fn] ?? null })),
      storage: { from: () => ({ upload: async () => ({ error: null }), remove }) },
    }
    const next = vi.fn()
    await makeNextFile({ admin, next }, "r1")

    expect(remove).toHaveBeenCalledWith(["r1/tasks.xlsx"])
    expect(admin.rpc).toHaveBeenCalledWith("yearly_record_files_removed", { p_paths: ["r1/tasks.xlsx"] })
    expect(next).not.toHaveBeenCalled()
  })
})
