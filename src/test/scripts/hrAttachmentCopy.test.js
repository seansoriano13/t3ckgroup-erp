import { describe, expect, it } from "vitest"
import {
  copiedDescriptor,
  needsCopy,
  needsOriginalDeleted,
  originalDeletedDescriptor,
  parseCloudinaryUrl,
  privatePathFor,
} from "../../../scripts/lib/hrAttachmentCopy.mjs"

describe("parseCloudinaryUrl", () => {
  it("reads an image: version dropped, extension dropped from the public id", () => {
    expect(parseCloudinaryUrl("https://res.cloudinary.com/demo/image/upload/v1700/task-attachments/med%20cert.jpg")).toEqual({
      cloudName: "demo",
      resourceType: "image",
      publicId: "task-attachments/med cert",
    })
  })

  it("keeps the extension on a raw file", () => {
    expect(parseCloudinaryUrl("https://res.cloudinary.com/demo/raw/upload/v1/abc123.pdf")).toEqual({
      cloudName: "demo",
      resourceType: "raw",
      publicId: "abc123.pdf",
    })
  })

  it("refuses anything that is not a Cloudinary upload link", () => {
    expect(parseCloudinaryUrl("https://example.com/image/upload/a.jpg")).toBeNull()
    expect(parseCloudinaryUrl("not a url")).toBeNull()
    expect(parseCloudinaryUrl("https://res.cloudinary.com/demo/image/fetch/a.jpg")).toBeNull()
  })
})

describe("the two steps", () => {
  const cloud = { url: "https://res.cloudinary.com/demo/image/upload/v1/a.jpg", name: "a.jpg", type: "image/jpeg", bytes: 10 }

  it("copies only what still sits on Cloudinary", () => {
    expect(needsCopy(cloud)).toBe(true)
    expect(needsCopy({ path: "x/y", bucket: "hr-attachments" })).toBe(false)
    expect(needsCopy(null)).toBe(false)
  })

  it("keeps the original link until the delete step, then drops it", () => {
    const path = privatePathFor("emp-1", cloud, "u-1")
    expect(path).toBe("emp-1/u-1-a.jpg")
    const copied = copiedDescriptor(cloud, path, 12)
    expect(copied).toMatchObject({ path, bucket: "hr-attachments", bytes: 12, migratedFrom: cloud.url })
    expect(copied.url).toBeUndefined()
    expect(needsCopy(copied)).toBe(false)
    expect(needsOriginalDeleted(copied)).toBe(true)

    const done = originalDeletedDescriptor(copied, "2027-01-03T00:00:00.000Z")
    expect(done.migratedFrom).toBeUndefined()
    expect(done.originalDeletedAt).toBe("2027-01-03T00:00:00.000Z")
    expect(needsOriginalDeleted(done)).toBe(false)
  })

  it("makes a file name safe for a storage path", () => {
    expect(privatePathFor("e", { name: "Medical Cert (1).pdf" }, "u")).toBe("e/u-Medical_Cert__1_.pdf")
  })
})
