import { beforeEach, describe, expect, it } from "vitest"
import { HR_ATTACHMENTS_BUCKET, isPrivateFile, privateFileService } from "./privateFileService"
import { resetStorageStubs, storageObjects } from "@/test/msw/storage"

const file = (name = "med cert.pdf", type = "application/pdf") => new File(["hello"], name, { type })

describe("privateFileService", () => {
  beforeEach(() => resetStorageStubs())

  it("stores an HR file under the applicant's id and returns a descriptor with a path, never a link", async () => {
    const d = await privateFileService.hrUploader("emp-1")(file())

    expect(d.url).toBeUndefined()
    expect(d).toMatchObject({ bucket: HR_ATTACHMENTS_BUCKET, name: "med cert.pdf", type: "application/pdf" })
    expect(d.path).toMatch(/^emp-1\/[0-9a-f-]{36}-med_cert\.pdf$/)
    expect(storageObjects.has(`${HR_ATTACHMENTS_BUCKET}/${d.path}`)).toBe(true)
  })

  it("refuses an upload with no folder", async () => {
    await expect(privateFileService.upload(HR_ATTACHMENTS_BUCKET, "", file())).rejects.toThrow(/Missing/)
  })

  it("signs private files and passes public ones through", async () => {
    const d = await privateFileService.hrUploader("emp-1")(file())
    const publicOne = { url: "https://res.cloudinary.com/c/image/upload/v1/a.jpg", name: "a.jpg" }

    const [signed, untouched] = await privateFileService.withUrls([d, publicOne])

    expect(signed.url).toContain(`/object/sign/${HR_ATTACHMENTS_BUCKET}/${d.path}`)
    expect(signed.url).toContain("token=")
    expect(untouched).toBe(publicOne)
  })

  it("gives a file that is gone no link", async () => {
    const [gone] = await privateFileService.withUrls([{ path: "emp-1/missing.pdf", bucket: HR_ATTACHMENTS_BUCKET, name: "x.pdf" }])
    expect(gone.url).toBeNull()
  })

  it("tells private files from public ones", () => {
    expect(isPrivateFile({ path: "a/b" })).toBe(true)
    expect(isPrivateFile({ url: "https://x", path: "a/b" })).toBe(false)
    expect(isPrivateFile({ url: "https://x" })).toBe(false)
  })
})
