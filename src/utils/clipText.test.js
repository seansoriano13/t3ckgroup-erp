import { describe, expect, it } from "vitest"
import { clipText } from "./clipText"

describe("clipText", () => {
  it("keeps a short text as it is", () => {
    expect(clipText("Hello", 50)).toBe("Hello")
    expect(clipText(null, 50)).toBe("")
  })

  it("cuts a long text at the length", () => {
    expect(clipText("abcdef", 3)).toBe("abc")
  })

  it("never leaves half an emoji at the cut", () => {
    const text = `${"x".repeat(49)}😀 and more`
    const clipped = clipText(text, 50)
    expect(clipped).toBe("x".repeat(49))
    expect(clipped.isWellFormed()).toBe(true)
  })

  it("keeps a whole emoji that fits", () => {
    expect(clipText(`${"x".repeat(48)}😀 and more`, 50)).toBe(`${"x".repeat(48)}😀`)
  })
})
