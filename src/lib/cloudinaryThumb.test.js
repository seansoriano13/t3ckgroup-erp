import { describe, expect, it } from "vitest"
import { cloudinaryFirstPage, cloudinaryThumb } from "./cloudinaryThumb"

/**
 * Previews and avatars were loading the full upload (about 300 KB, up to
 * 1920px) to fill a box a few hundred pixels wide. Cloudinary resizes on the
 * fly when the delivery URL carries a transformation, so a preview asks for a
 * small copy and the full file is fetched only when someone opens it.
 */
describe("cloudinaryThumb", () => {
  const original = "https://res.cloudinary.com/dz83w2ck8/image/upload/v1712345678/task-attachments/abc.jpg"

  it("asks Cloudinary for a resized, auto-format copy of an uploaded image", () => {
    expect(cloudinaryThumb(original, { width: 400 })).toBe(
      "https://res.cloudinary.com/dz83w2ck8/image/upload/c_limit,w_400,q_auto,f_auto/v1712345678/task-attachments/abc.jpg",
    )
  })

  it("crops to a square when a height is given (avatars)", () => {
    expect(cloudinaryThumb(original, { width: 96, height: 96 })).toBe(
      "https://res.cloudinary.com/dz83w2ck8/image/upload/c_fill,w_96,h_96,q_auto,f_auto/v1712345678/task-attachments/abc.jpg",
    )
  })

  it.each([
    ["a Cloudinary video", "https://res.cloudinary.com/c/video/upload/v1/task-attachments/clip.mp4"],
    ["a Cloudinary raw file", "https://res.cloudinary.com/c/raw/upload/v1/task-attachments/report.pdf"],
    ["a Supabase signed URL", "https://x.supabase.co/storage/v1/object/sign/bug-reports/a.png?token=t"],
    ["a local preview", "blob:http://localhost/123"],
    ["a data URI", "data:image/gif;base64,R0lGOD"],
    ["a Google profile photo", "https://lh3.googleusercontent.com/a/abc=s96-c"],
  ])("leaves %s untouched", (_label, url) => {
    expect(cloudinaryThumb(url, { width: 400 })).toBe(url)
  })

  it("leaves a URL that already carries a transformation untouched", () => {
    const transformed = "https://res.cloudinary.com/c/image/upload/w_200/v1/a.jpg"
    expect(cloudinaryThumb(transformed, { width: 400 })).toBe(transformed)
  })

  it("passes empty values through", () => {
    expect(cloudinaryThumb(null, { width: 400 })).toBeNull()
    expect(cloudinaryThumb("", { width: 400 })).toBe("")
  })
})

/**
 * The Files under a Canvass price show each file's first page, so the Boss sees which quotation it is
 * before opening it. Cloudinary draws page 1 of a PDF uploaded as an image when the URL asks for it.
 */
describe("cloudinaryFirstPage", () => {
  const pdf = "https://res.cloudinary.com/dz83w2ck8/image/upload/v1793925588/task-attachments/quote.pdf"

  it("asks Cloudinary for page 1 of a PDF as a small JPEG", () => {
    expect(cloudinaryFirstPage(pdf)).toBe(
      "https://res.cloudinary.com/dz83w2ck8/image/upload/pg_1,c_limit,w_240,q_auto/v1793925588/task-attachments/quote.jpg",
    )
  })

  it("makes a picture small, like any preview", () => {
    expect(cloudinaryFirstPage("https://res.cloudinary.com/c/image/upload/v1/a/photo.PNG", { width: 160 })).toBe(
      "https://res.cloudinary.com/c/image/upload/c_limit,w_160,q_auto,f_auto/v1/a/photo.PNG",
    )
  })

  it.each([
    ["a Word file", "https://res.cloudinary.com/c/image/upload/v1/a/quote.docx"],
    ["a raw upload", "https://res.cloudinary.com/c/raw/upload/v1/a/quote.pdf"],
    ["an already-transformed URL", "https://res.cloudinary.com/c/image/upload/pg_1,w_240/v1/a/quote.pdf"],
    ["a Supabase signed URL", "https://x.supabase.co/storage/v1/object/sign/files/quote.pdf?token=t"],
    ["no URL", undefined],
  ])("has no picture for %s", (_name, url) => {
    expect(cloudinaryFirstPage(url)).toBeNull()
  })
})
