import { describe, expect, it } from "vitest"
import { kindOfRequest } from "../../../scripts/yearly-record/requests.mjs"

// #1848: what the PDF job's browser may ask for. Its requests carry the service-role key, so only reads pass.

const where = { supabaseUrl: "https://ref.supabase.co", harnessOrigin: "http://127.0.0.1:5199" }
const kind = (method, url) => kindOfRequest({ method, url }, where)

describe("the PDF job's browser", () => {
  it("reads tables, the print's functions, signatures and Packing List files", () => {
    expect(kind("GET", "https://ref.supabase.co/rest/v1/ipas?select=state&id=eq.1")).toBe("data")
    expect(kind("POST", "https://ref.supabase.co/rest/v1/rpc/costing_matrix_read")).toBe("data")
    expect(kind("GET", "https://ref.supabase.co/storage/v1/object/signatures/a/b.png")).toBe("data")
    expect(kind("GET", "https://ref.supabase.co/storage/v1/object/transmittal-packing-lists/a.pdf")).toBe("data")
    expect(kind("GET", "http://127.0.0.1:5199/scripts/yearly-record/harness.html")).toBe("app")
    expect(kind("GET", "https://fonts.googleapis.com/css2?family=Geist")).toBe("font")
    expect(kind("GET", "https://fonts.gstatic.com/s/geist/a.woff2")).toBe("font")
  })

  it.each([
    ["POST", "https://ref.supabase.co/rest/v1/ipas"],
    ["PATCH", "https://ref.supabase.co/rest/v1/ipas?id=eq.1"],
    ["DELETE", "https://ref.supabase.co/rest/v1/sil_leaves?id=eq.1"],
    ["POST", "https://ref.supabase.co/rest/v1/rpc/ipas_refresh_from_odoo"],
    ["GET", "https://ref.supabase.co/rest/v1/rpc/yearly_record_pdf_claim"],
    ["POST", "https://ref.supabase.co/functions/v1/odoo-po-ipas"],
    ["POST", "https://ref.supabase.co/storage/v1/object/signatures/a.png"],
    ["GET", "https://ref.supabase.co/storage/v1/object/backups/a"],
    ["GET", "https://ref.supabase.co/auth/v1/admin/users"],
    ["GET", "https://example.com/pixel.png"],
    ["GET", "http://127.0.0.1:54321/rest/v1/ipas"],
  ])("refuses %s %s", (method, url) => {
    expect(kind(method, url)).toBeNull()
  })
})
