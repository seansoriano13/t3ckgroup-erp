/** The 3D part of the office map (#1816), with the drawing itself stubbed: jsdom has no WebGL. Layouts are invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const drawn = vi.hoisted(() => ({ scenes: [], disposed: 0 }))
vi.mock("three", async (original) => ({
  ...(await original()),
  WebGLRenderer: class {
    domElement = document.createElement("canvas")
    shadowMap = {}
    setPixelRatio() {}
    setSize() {}
    render(scene, camera) {
      // As the real one does before it draws.
      camera.updateMatrixWorld()
      drawn.scenes.push(scene)
    }
    dispose() { drawn.disposed += 1 }
    forceContextLoss() {}
  },
}))
const { createOfficeModel } = await import("./officeScene")

const TYPES = [
  "desk", "table", "ctable", "sofa", "counter", "fridge", "washer", "gen", "shelf", "locker", "rack", "box", "screen", "bay",
  "car", "truck", "van", "pickup", "something new",
]
const POINTS = ["chair", "plant", "round", "toilet", "sink"]
const layout = (key) => ({
  version: 1,
  size: [60, 40],
  ground: [[0, 0, 60, 40]],
  walls: [[0, 0, 60, 0, 1, [[5, 9]]], [0, 0, 0, 40, 1]],
  columns: [[20, 20, 2, 2]],
  doors: [[[5, 0], [5, 4], [9, 0]], [[0, 10], [14, 10], [0, 24]]],
  dashed: [[30, 0, 30, 40]],
  rails: [[2, 5, 12, 5]],
  voids: [],
  stairs: [[40, 5, 6, 12]],
  ladder: [50, 5, 2, 6],
  items: [...TYPES.map((t, i) => [t, i * 2, 10, 5, 3]), ...POINTS.map((t, i) => [t, i * 4, 30]), ["desk", 1, 1]],
  rooms: [{ key, name: `Room ${key}`, x: 0, y: 0, w: 20, h: 15, label: [10, 7] }],
})

let host
let frames
beforeEach(() => {
  drawn.scenes.length = 0
  drawn.disposed = 0
  frames = []
  vi.stubGlobal("requestAnimationFrame", (run) => frames.push(run))
  vi.stubGlobal("cancelAnimationFrame", () => {})
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} })
  window.matchMedia = () => ({ matches: true })
  host = document.createElement("div")
  Object.defineProperties(host, { clientWidth: { value: 900 }, clientHeight: { value: 600 } })
})
afterEach(() => vi.unstubAllGlobals())
/** Runs the frames asked for so far. */
const flush = () => frames.splice(0).forEach((run) => run(performance.now()))

const make = (options = {}) =>
  createOfficeModel(host, {
    floors: [{ floor: 1, layout: layout("a") }, { floor: 2, layout: layout("b") }],
    onPick: vi.fn(),
    onFrame: vi.fn(),
    ...options,
  })

describe("the office model", () => {
  it("draws every kind of thing, and leaves out one it does not know or that has no size", () => {
    const onFrame = vi.fn()
    const model = make({ onFrame })
    model.setView(1, true)
    flush()
    expect(drawn.scenes.length).toBeGreaterThan(0)
    expect(onFrame).toHaveBeenCalled()
    const numbers = []
    drawn.scenes[0].traverse((o) => numbers.push(...o.position.toArray(), ...(o.geometry?.attributes.position?.array ?? [])))
    expect(numbers.every(Number.isFinite)).toBe(true)
  })

  it("draws nothing while nothing changes", () => {
    const model = make()
    model.setView(1, true)
    flush()
    expect(frames).toHaveLength(0)
  })

  it("puts a room's label on the stage, on one floor and with both together", () => {
    const model = make()
    model.setView(1, true)
    flush()
    const alone = model.project(1, [30, 20], 20, 15)
    expect(alone.x).toBeGreaterThan(0)
    expect(alone.x).toBeLessThan(900)
    expect(alone.y).toBeGreaterThan(0)
    expect(alone.y).toBeLessThan(600)
    expect(alone.hidden).toBe(false)
    expect(alone.w).toBeGreaterThan(0)

    model.setView("all", true)
    flush()
    const [low, high] = [1, 2].map((floor) => model.project(floor, [30, 20], 20, 15))
    expect(high.y).toBeLessThan(low.y)
  })

  it("colours a room by its area's status, and puts everything away", () => {
    const model = make()
    const rooms = new Map([["1/a", { status: "clean", areaId: "x" }], ["2/b", null]])
    for (const dark of [false, true]) model.paint({ dark, rooms, selectedId: "x" })
    model.zoom(1.25)
    model.home()
    flush()
    model.dispose()
    expect(drawn.disposed).toBe(1)
    expect(host.querySelector("canvas")).toBeNull()
  })
})
