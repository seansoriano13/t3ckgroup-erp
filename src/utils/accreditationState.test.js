import { describe, expect, it } from "vitest"

import { accreditationWord } from "./accreditationState"

describe("accreditationWord", () => {
  it.each([
    [{ state: "accredited" }, "Accredited"],
    [{ state: "not_accredited" }, "Not accredited"],
    [{ state: "expired", renewing: false }, "Expired"],
    [{ state: "expired", renewing: true, renewing_since: "2026-12-05" }, "Renewing since Dec 5, 2026"],
    [{ state: "expired", renewing: true }, "Renewing"],
  ])("words %o", (state, words) => {
    expect(accreditationWord(state)).toBe(words)
  })
})
