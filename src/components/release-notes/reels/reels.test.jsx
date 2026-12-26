import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { captionsFor, previewEnd } from "./captions"
import { REELS, visibleReels } from "./index"
import ReelShelf from "./ReelShelf"
import ReelViewer from "./ReelViewer"
import ReelNudge from "./ReelNudge"
import { threadsOf } from "./commentThreads"
import { createViewLog } from "./viewLog"
import { createStage } from "./stage"

const submit = vi.hoisted(() => vi.fn())
vi.mock("@/services/bugReportService", () => ({ bugReportService: { submit } }))
const service = vi.hoisted(() => ({
  mine: vi.fn(),
  listComments: vi.fn(),
  addComment: vi.fn(),
  removeComment: vi.fn(),
  setSaved: vi.fn(),
  share: vi.fn(),
  recordView: vi.fn(),
  recordOffer: vi.fn(),
}))
vi.mock("@/services/releaseReelService", () => ({ releaseReelService: service }))
const ANA = { id: "ana", name: "Ana Demo" }
const BEN = { id: "ben", name: "Ben Demo" }
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "ana", name: "Ana Demo" } }) }))
vi.mock("@/hooks/useEmployees", () => ({ useEmployees: () => ({ data: [ANA, BEN] }) }))

const nothing = { comments: {}, saved: [], watched: [], put_off: [] }
const Providers = ({ children }) => {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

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
  Object.values(service).forEach((fn) => fn.mockReset().mockResolvedValue(undefined))
  service.mine.mockResolvedValue(nothing)
  service.listComments.mockResolvedValue([])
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
  const shelf = (props) => render(<ReelShelf reels={REELS} watched={new Set()} saved={new Set()} onOpen={() => {}} {...props} />)

  it("opens the reel that is pressed, and marks one already watched", () => {
    const onOpen = vi.fn()
    shelf({ watched: new Set([REELS[0].id]), onOpen })
    expect(screen.getAllByText("Watched")).toHaveLength(1)
    expect(screen.getAllByText("New")).toHaveLength(REELS.length - 1)
    fireEvent.click(screen.getByRole("button", { name: `Watch: ${REELS[1].title}` }))
    expect(onOpen).toHaveBeenCalledWith(REELS[1].id)
  })

  it("has a Saved tab once something is saved, and never an empty shelf", () => {
    const view = shelf()
    expect(screen.queryByRole("tab", { name: /Saved/ })).toBeNull()
    view.rerender(<ReelShelf reels={REELS} watched={new Set()} saved={new Set([REELS[1].id])} onOpen={() => {}} />)
    fireEvent.click(screen.getByRole("tab", { name: "Saved (1)" }))
    expect(screen.getAllByRole("button", { name: /^Watch:/ })).toHaveLength(1)
    view.rerender(<ReelShelf reels={REELS} watched={new Set()} saved={new Set()} onOpen={() => {}} />)
    expect(screen.getAllByRole("button", { name: /^Watch:/ })).toHaveLength(REELS.length)
  })
})

describe("the Dashboard card", () => {
  const card = async (mine) => {
    service.mine.mockResolvedValue({ ...nothing, ...mine })
    render(<ReelNudge />, { wrapper: Providers })
    await screen.findByLabelText("New reels")
  }

  it("offers the next reel not watched yet, and says how many are left", async () => {
    await card({ watched: [REELS[0].id] })
    expect(screen.getByText(REELS[1].title)).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`${REELS.length - 1} new reels to watch`))).toBeInTheDocument()
    expect(service.recordOffer).toHaveBeenCalledWith(REELS[1].id, "dashboard", "shown")
    fireEvent.click(screen.getByRole("button", { name: "Watch" }))
    expect(service.recordOffer).toHaveBeenCalledWith(REELS[1].id, "dashboard", "watch")
  })

  it("is gone once everything is watched, or hidden with the X", async () => {
    await card({ watched: [REELS[0].id] })
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hide these reels" })))
    await waitFor(() => expect(screen.queryByLabelText("New reels")).toBeNull())
    for (const reel of REELS.slice(1)) expect(service.recordOffer).toHaveBeenCalledWith(reel.id, "dashboard", "later")
  })
})

describe("the preview in What's New", () => {
  it("stops partway, before a line starts, so there is something left to watch", () => {
    for (const { script } of REELS) {
      const stop = previewEnd(script)
      expect(stop).toBeGreaterThan(script.end * 0.35)
      expect(stop).toBeLessThan(script.end * 0.7)
    }
  })
})

describe("the view log", () => {
  const reel = { id: "a", script: { end: 40 } }

  it("counts the tenths that really played, and sends now and then, not every frame", () => {
    const send = vi.fn()
    const log = createViewLog({ reel, source: "link", send })
    log.tick(0.5, 0.5, { sound: false })
    expect(send).not.toHaveBeenCalled() // a scroll past is not a view
    for (let at = 1; at <= 12; at += 0.5) log.tick(0.5, at, { sound: true })
    log.tick(0.5, 39, { sound: false }) // skipped to the end
    log.finish()
    expect(send.mock.calls.length).toBeLessThanOrEqual(3)
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ reelId: "a", source: "link", parts: 0b1000001111, sound: true, finished: true }))
    log.flush()
    expect(send.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it("carries on from what What's New already played", () => {
    const send = vi.fn()
    const log = createViewLog({ reel, source: "whats_new", startAt: 10, send })
    log.tick(0.1, 10.1, { sound: false })
    expect(send.mock.calls[0][0]).toMatchObject({ parts: 0b111 })
    expect(send.mock.calls[0][0].seconds).toBeCloseTo(10.1)
  })
})

describe("comment threads", () => {
  const c = (id, extra) => ({ id, parent_id: null, removed_at: null, ...extra })

  it("puts the newest thread first, with its replies in order, and hides removed ones nothing hangs on", () => {
    const threads = threadsOf([
      c("old"),
      c("gone", { removed_at: "x" }),
      c("held", { removed_at: "x" }),
      c("r1", { parent_id: "held" }),
      c("r2", { parent_id: "held" }),
      c("r3", { parent_id: "held", removed_at: "x" }),
    ])
    expect(threads.map((t) => [t.comment.id, t.replies.map((r) => r.id)])).toEqual([["held", ["r1", "r2"]], ["old", []]])
  })
})

describe("the viewer", () => {
  const show = async (props = {}) => {
    const handlers = { onReel: vi.fn(), onClose: vi.fn() }
    const ui = (reelId) => <ReelViewer reels={REELS} reelId={reelId} {...handlers} {...props} />
    const view = render(ui(REELS[0].id), { wrapper: Providers })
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
    fireEvent.click(inLive("Comment"))
    fireEvent.click(inLive("Ask IT privately"))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Does it count half days?  " } })
    await act(async () => fireEvent.click(inLive("Send")))
    expect(submit).toHaveBeenCalledWith({
      description: `Question about the reel "${REELS[0].title}":\nDoes it count half days?`,
      pageUrl: `/release-notes?reel=${REELS[0].id}`,
    })
  })

  it("offers the next one at the end", async () => {
    const { onReel } = await show({ from: { source: "dashboard" } })
    const bar = live().querySelector("[role=slider]")
    fireEvent.pointerDown(bar, { clientX: 389.5 })
    fireEvent.pointerUp(bar)
    await waitFor(() => expect(inLive("Watch again")).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(inLive("Next reel"))
    expect(onReel).toHaveBeenCalledWith(REELS[1].id)
  })

  it("closes with Escape", async () => {
    const { onClose } = await show()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it("saves a reel, and takes it back", async () => {
    await show()
    service.mine.mockResolvedValue({ ...nothing, saved: [REELS[0].id] })
    await act(async () => fireEvent.click(inLive("Save")))
    expect(service.setSaved).toHaveBeenCalledWith(REELS[0].id, true)
    await waitFor(() => expect(inLive("Saved")).toBeTruthy())
    await act(async () => fireEvent.click(inLive("Saved")))
    expect(service.setSaved).toHaveBeenLastCalledWith(REELS[0].id, false)
  })

  it("answers a comment, telling the person who wrote it, and keeps the letters away from the reel", async () => {
    service.listComments.mockResolvedValue([
      { id: "c1", parent_id: null, content: "Half days too?", mentions: [], created_at: "2026-12-27T00:00:00Z", removed_at: null, author: BEN },
    ])
    await show({ commentId: "c1" })
    await screen.findByText("Half days too?")
    fireEvent.click(inLive("Reply"))
    const box = screen.getByRole("textbox", { name: "Write a comment" })
    expect(box).toHaveValue("@Ben Demo ")
    fireEvent.keyDown(box, { key: "m" })
    expect(localStorage.getItem("release_reels_sound")).toBeNull()
    fireEvent.change(box, { target: { value: "@Ben Demo yes" } })
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send comment" })))
    expect(service.addComment).toHaveBeenCalledWith(REELS[0].id, "@Ben Demo yes", { parentId: "c1", mentions: [BEN] })
    expect(box).toHaveValue("")
    expect(inLive("Remove")).toBeUndefined() // Ben's, and Ana is not a Super Admin
  })

  it("keeps what was typed when sending fails", async () => {
    service.addComment.mockRejectedValue(new Error("No connection"))
    await show()
    fireEvent.click(inLive("Comment"))
    const box = await screen.findByRole("textbox", { name: "Write a comment" })
    fireEvent.change(box, { target: { value: "Nice" } })
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send comment" })))
    expect(box).toHaveValue("Nice")
  })
})
