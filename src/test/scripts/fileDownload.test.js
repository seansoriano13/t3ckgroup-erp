// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { createDownloader, projectUrl } from "../../../scripts/lib/fileDownload.mjs"
import { supabaseFiles } from "../../../scripts/lib/fileSources.mjs"

const BASE = "https://res.cloudinary.com/made-up"
const stored = (path, etag = "e1", size = 5) => ({ bucket: "hr-attachments", path, size: String(size), type: "text/plain", etag, updated: "x" })

describe("downloading", () => {
  const make = (fetchImpl) => createDownloader({ supabaseUrl: "https://x.example.test", serviceKey: "key", retryDelayMs: 0, fetchImpl })
  const supabaseFile = supabaseFiles([stored("a b/c#.pdf")])[0]

  it("uses GET with the key for Supabase only", async () => {
    const fetchImpl = vi.fn(async () => new Response("12345"))
    await make(fetchImpl)(supabaseFile)
    await make(fetchImpl)({ source: "cloudinary", url: `${BASE}/raw/upload/v1/a` })
    const [[url, init], [, other]] = fetchImpl.mock.calls
    expect(url).toBe("https://x.example.test/storage/v1/object/authenticated/hr-attachments/a%20b/c%23.pdf")
    expect(init.method).toBeUndefined()
    expect(init.headers.authorization).toBe("Bearer key")
    expect(JSON.stringify(other.headers)).not.toContain("key")
  })

  it("refuses a cut-off file or an error page", async () => {
    await expect(make(async () => new Response("123"))(supabaseFile)).rejects.toThrow("wrong size")
    await expect(
      make(async () => new Response("123", { headers: { "content-length": "9" } }))({ source: "cloudinary", url: BASE }),
    ).rejects.toThrow("wrong size")
  })

  it("works out the project address", () => {
    expect(projectUrl({ PROD_DB_URL: "postgresql://postgres.abc:pw@pooler.example.test:5432/postgres" })).toBe("https://abc.supabase.co")
    expect(projectUrl({ PROD_DB_URL: "postgresql://postgres:pw@db.abc.supabase.co:5432/postgres" })).toBe("https://abc.supabase.co")
    expect(() => projectUrl({ PROD_DB_URL: "postgresql://postgres:pw@127.0.0.1:5432/postgres" })).toThrow("PROD_SUPABASE_URL")
  })
})
