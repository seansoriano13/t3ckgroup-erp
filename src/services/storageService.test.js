import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isLocalSupabaseUrl, LOCAL_UPLOAD_BUCKET, storageService } from "./storageService"
import { supabase } from "@/lib/supabase"
import { stubCloudinaryUpload } from "@/test/msw/server"

/**
 * Ticket #894: uploads from `pnpm dev` (local Supabase) go to the local
 * `attachments` bucket, never to the Cloudinary account. Staging and production
 * keep Cloudinary. The Supabase client is replaced with a fake so the test can
 * see exactly which bucket and path received the file.
 */
const { upload, getPublicUrl, invoke } = vi.hoisted(() => ({
  invoke: vi.fn(),
  upload: vi.fn(),
  getPublicUrl: vi.fn(),
}))

vi.mock("@/lib/supabase", () => ({
  supabase: {
    storage: {
      from: vi.fn(() => ({ upload, getPublicUrl })),
    },
    functions: { invoke },
  },
}))

// Compression is not what these tests are about; pass the file through.
vi.mock("browser-image-compression", () => ({ default: vi.fn(async (file) => file) }))

const LOCAL_URL = "http://127.0.0.1:54321"
const file = (name = "receipt.pdf", type = "application/pdf", size = 2048) =>
  new File(["x".repeat(size)], name, { type })

/** The test environment has no XMLHttpRequest; this fake records the form and answers like Cloudinary. */
const sentForms = []
const xhrAnswers = [] // queued { status, body } answers; empty means success
class FakeXhr {
  upload = {}
  open() {}
  addEventListener() {}
  send(form) {
    const fields = {}
    form.forEach((v, k) => (fields[k] = v))
    sentForms.push(fields)
    const answer = xhrAnswers.shift()
    this.status = answer?.status ?? 200
    this.responseText = JSON.stringify(
      answer?.body ?? { secure_url: "https://res.cloudinary.test/raw/receipt.pdf", bytes: 2048 },
    )
    queueMicrotask(() => this.onload())
  }
}

describe("isLocalSupabaseUrl", () => {
  it("recognises the local stack on every loopback spelling", () => {
    expect(isLocalSupabaseUrl("http://127.0.0.1:54321")).toBe(true)
    expect(isLocalSupabaseUrl("http://localhost:54321")).toBe(true)
    expect(isLocalSupabaseUrl("http://[::1]:54321")).toBe(true)
  })

  it("treats staging, production, the test host and blanks as remote", () => {
    expect(isLocalSupabaseUrl("http://supabase.test")).toBe(false)
    expect(isLocalSupabaseUrl("https://abcdefgh.supabase.co")).toBe(false)
    expect(isLocalSupabaseUrl("https://staging.example.com")).toBe(false)
    expect(isLocalSupabaseUrl("")).toBe(false)
    expect(isLocalSupabaseUrl(undefined)).toBe(false)
    expect(isLocalSupabaseUrl("not a url")).toBe(false)
  })

  it("does not match a hostname that merely contains localhost", () => {
    expect(isLocalSupabaseUrl("https://localhost.evil.example")).toBe(false)
  })
})

describe("storageService upload routing", () => {
  beforeEach(() => {
    sentForms.length = 0
    xhrAnswers.length = 0
    vi.stubGlobal("XMLHttpRequest", FakeXhr)
    invoke.mockResolvedValue({ data: { success: true, signature: "sig", timestamp: 123, api_key: "k" }, error: null })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    upload.mockReset()
    invoke.mockReset()
    getPublicUrl.mockReset()
    supabase.storage.from.mockClear()
  })

  describe("on the local Supabase stack", () => {
    const useLocalStack = () => {
      vi.stubEnv("VITE_SUPABASE_URL", LOCAL_URL)
      upload.mockResolvedValue({ error: null })
      getPublicUrl.mockImplementation((path) => ({
        data: { publicUrl: `${LOCAL_URL}/storage/v1/object/public/${LOCAL_UPLOAD_BUCKET}/${path}` },
      }))
    }

    it("stores a document in the attachments bucket and returns its public URL", async () => {
      useLocalStack()

      const descriptor = await storageService.uploadFileToCloudinary(file("Site Report.pdf"))

      expect(supabase.storage.from).toHaveBeenCalledWith(LOCAL_UPLOAD_BUCKET)
      expect(upload).toHaveBeenCalledTimes(1)
      const [path, sent, options] = upload.mock.calls[0]
      expect(path).toMatch(/-Site_Report\.pdf$/)
      expect(sent).toBeInstanceOf(File)
      expect(options).toEqual({ contentType: "application/pdf", upsert: false })
      expect(descriptor).toEqual({
        url: `${LOCAL_URL}/storage/v1/object/public/attachments/${path}`,
        name: "Site Report.pdf",
        type: "application/pdf",
        bytes: 2048,
      })
    })

    it("stores an image through the same bucket and returns a plain URL", async () => {
      useLocalStack()

      const url = await storageService.uploadToCloudinary(file("photo.png", "image/png"))

      expect(upload.mock.calls[0][0]).toMatch(/-photo\.png$/)
      expect(url.startsWith(`${LOCAL_URL}/storage/v1/object/public/attachments/`)).toBe(true)
    })

    it("replaces characters that are unsafe in a storage path", async () => {
      useLocalStack()

      await storageService.uploadFileToCloudinary(file("Plan (final) #2.pdf"))

      expect(upload.mock.calls[0][0]).toMatch(/-Plan__final___2\.pdf$/)
    })

    it("surfaces a storage rejection as a readable error", async () => {
      useLocalStack()
      upload.mockResolvedValue({ error: { message: "new row violates row-level security" } })

      await expect(storageService.uploadFileToCloudinary(file())).rejects.toThrow(
        "new row violates row-level security",
      )
    })
  })

  describe("on staging, production and the test host", () => {
    it("keeps uploading to Cloudinary and never touches Supabase Storage", async () => {
      vi.stubEnv("VITE_SUPABASE_URL", "http://supabase.test")
      stubCloudinaryUpload({ secure_url: "https://res.cloudinary.test/raw/receipt.pdf", bytes: 2048 })

      const descriptor = await storageService.uploadFileToCloudinary(file())

      expect(descriptor.url).toBe("https://res.cloudinary.test/raw/receipt.pdf")
      expect(supabase.storage.from).not.toHaveBeenCalled()
      expect(upload).not.toHaveBeenCalled()
    })
  })
  describe("signed uploads (#1621)", () => {
    const useRemote = () => {
      vi.stubEnv("VITE_SUPABASE_URL", "http://supabase.test")
      vi.stubEnv("VITE_CLOUDINARY_CLOUD_NAME", "test-cloud")
      vi.stubEnv("VITE_CLOUDINARY_UPLOAD_PRESET", "test-preset")
    }
    it("sends the signature, key and timestamp with the file", async () => {
      useRemote()
      await storageService.uploadFileToCloudinary(file())
      expect(invoke).toHaveBeenCalledWith("cloudinary-upload-sign", { body: { uploadPreset: "test-preset" } })
      expect(sentForms[0]).toMatchObject({ upload_preset: "test-preset", signature: "sig", timestamp: "123", api_key: "k" })
    })

    it("does not fall back when the person is not signed in", async () => {
      useRemote()
      invoke.mockResolvedValue({ data: null, error: { context: { status: 401 } } })
      await expect(storageService.uploadFileToCloudinary(file())).rejects.toThrow("signed in")
    })

    it("falls back to an unsigned upload when the function is down, unless signing is required", async () => {
      useRemote()
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      invoke.mockResolvedValue({ data: null, error: { context: { status: 500 } } })
      const d = await storageService.uploadFileToCloudinary(file())
      expect(d.url).toContain("res.cloudinary")
      expect(sentForms[0]).toEqual({ file: expect.anything(), upload_preset: "test-preset" })
      expect(warn).toHaveBeenCalled()

      vi.stubEnv("VITE_CLOUDINARY_REQUIRE_SIGNED", "true")
      await expect(storageService.uploadFileToCloudinary(file())).rejects.toThrow("Could not prepare")
      warn.mockRestore()
    })

  describe("720p videos", () => {
    const MB = 1024 * 1024
    const video = (mb) => {
      const f = new File(["v"], "clip.mp4", { type: "video/mp4" })
      Object.defineProperty(f, "size", { value: mb * MB })
      return f
    }
    const signWith720 = ({ body }) =>
      Promise.resolve({
        data: {
          success: true,
          signature: body.video ? "sig-720" : "sig",
          timestamp: 123,
          api_key: "k",
          ...(body.video ? { transformation: "c_limit,w_1280,h_1280,q_auto" } : {}),
        },
        error: null,
      })
    beforeEach(() => {
      vi.stubEnv("VITE_SUPABASE_URL", "http://supabase.test")
      vi.stubEnv("VITE_CLOUDINARY_CLOUD_NAME", "test-cloud")
      vi.stubEnv("VITE_CLOUDINARY_UPLOAD_PRESET", "test-preset")
      invoke.mockImplementation((_name, opts) => signWith720(opts))
    })

    it("asks for the 720p rule for a video of 40 MB or less and sends it as signed", async () => {
      await storageService.uploadFileToCloudinary(video(40))
      expect(invoke).toHaveBeenCalledWith("cloudinary-upload-sign", { body: { uploadPreset: "test-preset", video: true } })
      expect(sentForms[0]).toMatchObject({ signature: "sig-720", transformation: "c_limit,w_1280,h_1280,q_auto" })
    })

    it("stores bigger videos and other files as uploaded", async () => {
      await storageService.uploadFileToCloudinary(video(41))
      await storageService.uploadFileToCloudinary(file())
      expect(invoke).not.toHaveBeenCalledWith("cloudinary-upload-sign", expect.objectContaining({ body: expect.objectContaining({ video: true }) }))
      expect(sentForms.every((f) => !("transformation" in f))).toBe(true)
    })

    it("sends the video again without the rule when Cloudinary cannot shrink it", async () => {
      xhrAnswers.push({ status: 400, body: { error: { message: "Video is too large to process synchronously, please use an eager transformation with eager_async=true to resolve" } } })
      const d = await storageService.uploadFileToCloudinary(video(30))
      expect(d.url).toContain("res.cloudinary")
      expect(sentForms).toHaveLength(2)
      expect(sentForms[0].transformation).toBeDefined()
      expect(sentForms[1].transformation).toBeUndefined()
      expect(sentForms[1].signature).toBe("sig")
    })

    it("does not retry other Cloudinary errors", async () => {
      xhrAnswers.push({ status: 400, body: { error: { message: "Invalid Signature" } } })
      await expect(storageService.uploadFileToCloudinary(video(30))).rejects.toThrow("Invalid Signature")
      expect(sentForms).toHaveLength(1)
    })
  })
})
})
