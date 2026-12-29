/** The Canvass's accreditation badge (#2001): only once a paper has passed its date. */
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import CanvassAccreditationBadge from "./CanvassAccreditationBadge"

const show = (accreditation) => render(<CanvassAccreditationBadge accreditation={accreditation} />)

describe("CanvassAccreditationBadge", () => {
  it("says Renewing and since when, or that it expired", () => {
    show({ state: "expired", renewing: true, renewing_since: "2026-12-05" })
    expect(screen.getByText("Renewing since Dec 5, 2026")).toBeInTheDocument()
    show({ state: "expired", renewing: false })
    expect(screen.getByText("Accreditation expired")).toBeInTheDocument()
  })

  it.each([[{ state: "accredited" }], [{ state: "not_accredited" }], [undefined]])("shows nothing for %o", (state) => {
    show(state)
    expect(screen.queryByTestId("past-accreditation")).not.toBeInTheDocument()
  })
})
