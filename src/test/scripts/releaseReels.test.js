import { describe, expect, it } from "vitest"
import { cssForReel, openRecorder, startingValues } from "../../../scripts/release-reels/recorder.mjs"
import { asSpoken, guessSeconds, timed } from "../../../scripts/release-reels/voice.mjs"

describe("recording a release reel", () => {
  it("refuses to record anything but this computer", async () => {
    await expect(openRecorder({ url: "https://erp.example.com" })).rejects.toThrow(/Record only from this computer/)
    await expect(openRecorder({ apiUrl: "https://project.supabase.co" })).rejects.toThrow(/Record only from this computer/)
  })

  it("rewrites the app's CSS for a phone inside the page", () => {
    const css = cssForReel([
      [["@layer base"], ":root{--ink:#111}"],
      [["@layer utilities"], ".h{height:50dvh;width:10vw}"],
      [[], "body{margin:0}"],
    ])
    expect(css).toBe("@layer base{:host{--ink:#111}}\n@layer utilities{.h{height:422px;width:39px}}\n.B{margin:0}")
  })

  it("keeps the starting value of only the variables the CSS uses", () => {
    const css = ".a{border-style:var(--tw-border-style)}"
    expect(startingValues([["--tw-border-style", "solid"], ["--tw-unused", "0"]], css)).toBe("@layer properties{*,::before,::after{--tw-border-style:solid}}\n")
    expect(startingValues([["--tw-unused", "0"]], css)).toBe("")
  })
})

describe("speaking a release reel", () => {
  it("spells out the short names", () => {
    expect(asSpoken("HR keeps the list in the ERP. Each SOR has one.")).toBe("H.R. keeps the list in the E.R.P. Each S.O.R. has one.")
  })

  it("puts each line after the last one and its pause", () => {
    const script = timed([{ text: "One.", pause: 0.5 }, { text: "Two." }], [1, 2])
    expect(script).toEqual({
      end: 4.65,
      lines: [
        { text: "One.", pause: 0.5, at: 0.35, dur: 1 },
        { text: "Two.", pause: 0.8, at: 1.85, dur: 2 },
      ],
    })
  })

  it("guesses a longer time for a longer line", () => {
    expect(guessSeconds("Tap Send.")).toBeLessThan(guessSeconds("She adds a photo and a short note, then taps Send report."))
  })
})
