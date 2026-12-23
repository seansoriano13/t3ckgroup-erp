import { describe, expect, it } from "vitest"
import { buildAccreditationCertificate } from "./accreditationCertificate"

const certificate = {
  company_name: "Harbor <b>Trading</b>",
  kind: "construction_supplier",
  certificate_number: "SA-2027-0001",
  approved_on: "2027-01-31",
  valid_until: "2028-01-31",
}

describe("the Certificate of Accreditation", () => {
  it("states the company, kind, number and dates, with typed text escaped", () => {
    const html = buildAccreditationCertificate(certificate)
    for (const text of ["Certificate of Accreditation", "Construction Supplier", "SA-2027-0001", "Jan 31, 2027", "Jan 31, 2028"]) {
      expect(html).toContain(text)
    }
    expect(html).toContain("Harbor &lt;b&gt;Trading&lt;/b&gt;")
    expect(html).not.toContain("<b>Trading")
  })
})
