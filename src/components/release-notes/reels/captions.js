/**
 * Splits a reel's spoken lines into captions of a size the eye takes in at once, and gives each
 * word the moment it is said. Whole sentences come first; a long one is cut at a comma or before
 * "and", never after "the".
 */
const size = (words) => words.reduce((n, w) => n + w.text.length + 1, -1)
const LONGEST = 46

/** Each word of a line with its moment, spread over the line's length by how long the word takes to say. */
export function timedWords({ text, at, dur }) {
  const words = text.split(" ")
  const weights = words.map((w) => w.replace(/\W/g, "").length + 1.6 + (/[.?!]$/.test(w) ? 6 : /[,:]$/.test(w) ? 3 : 0))
  // The pause after the last word is silence after the line, not part of it.
  const total = weights.reduce((a, b) => a + b, 0) - (/[.?!]$/.test(text) ? 6 : 0)
  let t = at
  return words.map((word, i) => {
    const timed = { text: word, at: t }
    t += (weights[i] / total) * dur
    return timed
  })
}

function bestCut(words, goal) {
  let best = 1
  let cost = Infinity
  for (let i = 1; i < words.length; i++) {
    let c = Math.abs(size(words.slice(0, i)) - goal)
    if (/,$/.test(words[i - 1].text)) c -= 9
    if (/^(and|then|but|so|or)$/i.test(words[i].text)) c -= 5
    if (/^(a|an|the|your|her|to|of|at|in|on|and)$/i.test(words[i - 1].text)) c += 7
    if (c < cost) {
      cost = c
      best = i
    }
  }
  return best
}

export function captionsFor(lines) {
  return lines.flatMap((line) => {
    const sentences = [[]]
    for (const word of timedWords(line)) {
      sentences.at(-1).push(word)
      if (/[.?!:]$/.test(word.text)) sentences.push([])
    }
    const parts = []
    for (const sentence of sentences.filter((s) => s.length)) {
      if (parts.length && size(parts.at(-1)) + size(sentence) < 44) {
        parts.at(-1).push(...sentence)
        continue
      }
      let rest = sentence
      for (let left = Math.ceil(size(sentence) / LONGEST); left > 1; left--) {
        const cut = bestCut(rest, size(rest) / left)
        parts.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      parts.push(rest)
    }
    return parts
  })
}

/** Where a preview stops: before the line that comes after two fifths of the reel, mid-story. */
export function previewEnd({ lines, end }) {
  return (lines.find((line) => line.at > end * 0.4)?.at ?? end) - 0.25
}
