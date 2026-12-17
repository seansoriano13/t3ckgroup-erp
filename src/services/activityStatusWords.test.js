import { describe, expect, it } from "vitest"
import { meetingRequestService } from "./meetingRequestService"
import { db } from "@/test/db/store"

describe("meetingRequestService.statusWords", () => {
  const seedWords = (n) =>
    db.seed(
      "activity_status_words",
      Array.from({ length: n }, (_, i) => ({ word: `word ${i}`, uses: n - i, hidden: i % 10 === 0 })),
    )

  it("gives HR every word, hidden ones included, however many there are", async () => {
    seedWords(1250)

    const words = await meetingRequestService.statusWords({ includeHidden: true })

    expect(words).toHaveLength(1250)
    expect(words.at(-1).word).toBe("word 1249")
  })

  it("offers the 200 most used shown words while typing", async () => {
    seedWords(300)

    const words = await meetingRequestService.statusWords()

    expect(words).toHaveLength(200)
    expect(words.every((w) => !w.hidden)).toBe(true)
    expect(words[0].word).toBe("word 1")
  })
})
