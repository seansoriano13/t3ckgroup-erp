import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { captionsFor } from "./captions"
import { REELS, visibleReels } from "./index"
import ReelShelf from "./ReelShelf"
import ReelViewer from "./ReelViewer"
import { getWatched, setWatched } from "./reelPrefs"
import { createStage } from "./stage"

const submit = vi.hoisted(() => vi.fn())
vi.mock("@/services/bugReportService", () => ({ bugReportService: { submit } }))

const folder = (reel) => join(import.meta.dirname, reel.id)
const recordingOf = (reel) => JSON.parse(readFileSync(join(folder(reel), "recording.json"), "utf8"))
const realAnimate = Element.prototype.animate
const realRect = Element.prototype.getBoundingClientRect

// jsdom draws nothing: every element gets a size, and an animation is a thing with a time.
beforeEach(() => {
  Element.prototype.animate = vi.fn(() => ({ pause() {}, cancel() {}, currentTime: 0 }))
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 40, right: 390, bottom: 40 })
  HTMLMediaElement.prototype.play = vi.fn(async () => {})
  HTMLMediaElement.prototype.pause = vi.fn()
  vi.stubGlobal("fetch", async (url) => ({ ok: true, json: async () => recordingOf(REELS.find((reel) => url.includes(reel.id))) }))
  localStorage.clear()
  submit.mockReset()
})
afterEach(() => {
  Element.prototype.animate = realAnimate
  Element.prototype.getBoundingClientRect = realRect
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("each release reel", () => {
  it("has an id of its own", () => {
    expect(new Set(REELS.map((reel) => reel.id)).size).toBe(REELS.length)
  })

  for (const reel of REELS) {
    describe(reel.id, () => {
      it("says what it is, who it is for, the steps, and where to go next", () => {
        for (const field of ["title", "who", "bg", "ink", "cover"]) expect(reel[field], field).toBeTruthy()
        expect(reel.steps.length).toBeGreaterThan(0)
        expect(reel.action.label).toBeTruthy()
        expect(reel.action.to).toMatch(/^\/(?!\/)/)
        for (const file of ["recording.json", "script.json", "cover.webp"]) expect(existsSync(join(folder(reel), file)), file).toBe(true)
        if (!reel.draft) expect(reel.voice, "a reel staff can see has its voice").toBeTruthy()
      })

      it("keeps to about a minute, with its lines in order", () => {
        const { lines, end } = reel.script
        lines.forEach((line, i) => i && expect(line.at).toBeGreaterThanOrEqual(lines[i - 1].at + lines[i - 1].dur))
        expect(end).toBeGreaterThan(lines.at(-1).at + lines.at(-1).dur)
        expect(end).toBeLessThanOrEqual(75)
      })

      it("finds every screen and button its play names", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        const stage = await createStage(document.createElement("div"), reel, recordingOf(reel))
        for (let t = 0; t <= stage.end; t += 1) stage.draw(t)
        expect(warn.mock.calls).toEqual([])
      })

      it("was recorded with made-up people and no way out of the page", () => {
        const { screens } = recordingOf(reel)
        const html = Object.values(screens).join(" ")
        expect(html).not.toMatch(/<script|<iframe|\son\w+=|javascript:/i)
        expect(html.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/https?:\/\//)
        const words = html.replace(/<[^>]+>/g, " ")
        expect(words).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i)
        expect(words.match(/₱\s?[\d,.]*[1-9][\d,.]*/g)).toBeNull()
      })
    })
  }

  it("leaves the newer stage alone when an older one is taken down late", async () => {
    const host = document.createElement("div")
    const [older] = [await createStage(host, REELS[0], recordingOf(REELS[0])), await createStage(host, REELS[0], recordingOf(REELS[0]))]
    older.destroy()
    expect(host.shadowRoot.querySelectorAll(".stage")).toHaveLength(1)
  })

  it("keeps a draft away from staff", () => {
    const reels = [{ id: "a" }, { id: "b", draft: true }]
    expect(visibleReels(reels, false).map((r) => r.id)).toEqual(["a"])
    expect(visibleReels(reels, true).map((r) => r.id)).toEqual(["a", "b"])
  })
})

describe("captions", () => {
  it("keeps every word, in order, in pieces short enough to read", () => {
    const text = "Each box is one kind of work. Hugo is a department head, so he sees tasks to grade, and time off to approve."
    const captions = captionsFor([{ text, at: 1, dur: 7 }])
    expect(captions.flat().map((w) => w.text).join(" ")).toBe(text)
    for (const c of captions) expect(c.map((w) => w.text).join(" ").length).toBeLessThanOrEqual(60)
    const moments = captions.flat().map((w) => w.at)
    expect(moments).toEqual([...moments].sort((a, b) => a - b))
    expect(moments[0]).toBe(1)
    expect(moments.at(-1)).toBeLessThan(8)
  })
})

describe("the shelf", () => {
  it("opens the reel that is pressed, and marks one already watched", () => {
    const onOpen = vi.fn()
    render(<ReelShelf reels={REELS} watched={new Set([REELS[0].id])} onOpen={onOpen} />)
    expect(screen.getAllByText("Watched")).toHaveLength(1)
    expect(screen.getAllByText("New")).toHaveLength(REELS.length - 1)
    fireEvent.click(screen.getByRole("button", { name: `Watch: ${REELS[1].title}` }))
    expect(onOpen).toHaveBeenCalledWith(REELS[1].id)
  })

  it("remembers what was watched for each person", () => {
    setWatched("ana", new Set(["one", "two"]))
    expect([...getWatched("ana")]).toEqual(["one", "two"])
    expect(getWatched("ben").size).toBe(0)
  })
})

describe("the viewer", () => {
  const show = async (props = {}) => {
    const handlers = { onReel: vi.fn(), onClose: vi.fn(), onWatched: vi.fn() }
    const ui = (reelId) => (
      <MemoryRouter>
        <ReelViewer reels={REELS} reelId={reelId} {...handlers} {...props} />
      </MemoryRouter>
    )
    const view = render(ui(REELS[0].id))
    await waitFor(() => expect(document.querySelector(`[data-reel="${REELS[0].id}"] [role=status]`)).toBeNull())
    return { ...handlers, moveTo: (id) => view.rerender(ui(id)) }
  }
  const live = () => document.querySelector("[data-reel]:not([inert])")
  const inLive = (name) => [...live().querySelectorAll("button")].find((b) => b.textContent.trim() === name)

  it("shows one reel at a time, and the arrows move to the next", async () => {
    const { onReel, moveTo } = await show()
    expect(document.querySelectorAll("[data-reel]:not([inert])")).toHaveLength(1)
    expect(screen.getByRole("button", { name: "Previous reel" })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "Next reel" }))
    expect(onReel).toHaveBeenCalledWith(REELS[1].id)
    await act(async () => moveTo(REELS.at(-1).id))
    expect(live().dataset.reel).toBe(REELS.at(-1).id)
    expect(screen.getByRole("button", { name: "Next reel" })).toBeDisabled()
  })

  it("starts without sound, and remembers when it is turned on", async () => {
    await show()
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(inLive("Tap for sound")))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
    expect(localStorage.getItem("release_reels_sound")).toBe("on")
  })

  it("plays on without sound when the browser refuses it, and does not forget the choice", async () => {
    localStorage.setItem("release_reels_sound", "on")
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.reject(Object.assign(new Error("no"), { name: "NotAllowedError" })))
    await show()
    await waitFor(() => expect(inLive("Tap for sound")).toBeTruthy())
    expect(localStorage.getItem("release_reels_sound")).toBe("on")
  })

  it("lists the steps, and sends a question to IT with the reel it is about", async () => {
    submit.mockResolvedValue("1")
    await show()
    fireEvent.click(inLive("Steps"))
    expect(screen.getByText(REELS[0].steps[0])).toBeInTheDocument()
    fireEvent.click(inLive("Close"))
    fireEvent.click(inLive("Ask"))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Does it count half days?  " } })
    await act(async () => fireEvent.click(inLive("Send")))
    expect(submit).toHaveBeenCalledWith({
      description: `Question about the reel "${REELS[0].title}":\nDoes it count half days?`,
      pageUrl: `/release-notes?reel=${REELS[0].id}`,
    })
  })

  it("marks a reel watched at its end, then offers the next one", async () => {
    const { onWatched, onReel } = await show()
    const bar = live().querySelector("[role=slider]")
    fireEvent.pointerDown(bar, { clientX: 389.5 })
    fireEvent.pointerUp(bar)
    await waitFor(() => expect(onWatched).toHaveBeenCalledWith(REELS[0].id), { timeout: 3000 })
    fireEvent.click(inLive("Next reel"))
    expect(onReel).toHaveBeenCalledWith(REELS[1].id)
  })

  it("closes with Escape", async () => {
    const { onClose } = await show()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
