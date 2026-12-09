import { beforeEach, describe, expect, it, vi } from "vitest"
import imageCompression from "browser-image-compression"
import { resizePhoto } from "./resizePhoto"

vi.mock("browser-image-compression", () => ({ default: vi.fn(async (file) => new File(["s"], file.name, { type: file.type })) }))

const photo = (name = "p.jpg", type = "image/jpeg") => new File(["x"], name, { type })
const bitmapOf = (width, height) =>
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close() {} })))

describe("resizePhoto", () => {
  beforeEach(() => vi.clearAllMocks())

  it("shrinks a photo over 2,000 px on its longest side", async () => {
    bitmapOf(4000, 3000)
    const file = photo()
    const out = await resizePhoto(file)
    expect(imageCompression).toHaveBeenCalledWith(file, expect.objectContaining({ maxWidthOrHeight: 2000 }))
    expect(out).not.toBe(file)
  })

  it("sends a photo within 2,000 px as is", async () => {
    bitmapOf(2000, 1500)
    const file = photo()
    expect(await resizePhoto(file)).toBe(file)
    expect(imageCompression).not.toHaveBeenCalled()
  })

  it("never changes a GIF or an SVG", async () => {
    bitmapOf(5000, 5000)
    const gif = photo("a.gif", "image/gif")
    const svg = photo("a.svg", "image/svg+xml")
    expect(await resizePhoto(gif)).toBe(gif)
    expect(await resizePhoto(svg)).toBe(svg)
    expect(imageCompression).not.toHaveBeenCalled()
  })

  it("falls back to the original when resizing fails", async () => {
    bitmapOf(4000, 4000)
    imageCompression.mockRejectedValueOnce(new Error("boom"))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const file = photo()
    expect(await resizePhoto(file)).toBe(file)
  })
})
