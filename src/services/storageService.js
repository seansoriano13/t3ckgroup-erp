import { resizePhoto } from "../utils/resizePhoto"
import { shrinksOnUpload } from "../utils/attachments"
import { supabase } from "../lib/supabase"

/**
 * Bucket that holds uploads when the app runs against the local Supabase stack.
 * It is public (see supabase/config.toml), so the stored URL works in an <img>
 * the same way a Cloudinary URL does.
 */
export const LOCAL_UPLOAD_BUCKET = "attachments"

const LOCAL_HOSTNAMES = ["127.0.0.1", "localhost", "[::1]"]

/**
 * True when the Supabase URL points at the local stack (ticket #894). Uploads
 * then stay on the developer's machine instead of reaching the company's
 * Cloudinary account. Staging, production and the test host all return false.
 */
export function isLocalSupabaseUrl(url) {
  if (!url) return false
  try {
    return LOCAL_HOSTNAMES.includes(new URL(url).hostname)
  } catch {
    return false
  }
}

const usesLocalStorage = () => isLocalSupabaseUrl(import.meta.env.VITE_SUPABASE_URL)

/** Keeps letters, digits, dots, dashes and underscores; everything else becomes "_". */
const safeFileName = (name) => (name || "file").replace(/[^A-Za-z0-9._-]/g, "_")

/** Stores a file in the local Supabase Storage bucket and returns its public URL. */
async function uploadToLocalStorage(file, name) {
  const path = `${crypto.randomUUID()}-${safeFileName(name)}`
  const bucket = supabase.storage.from(LOCAL_UPLOAD_BUCKET)

  const { error } = await bucket.upload(path, file, {
    contentType: file.type || undefined,
    upsert: false,
  })
  if (error) throw new Error(error.message)

  return bucket.getPublicUrl(path).data.publicUrl
}

/**
 * Asks the server to sign a Cloudinary upload (#1621), so only a signed-in
 * employee can upload. Returns the form fields to send alongside the file.
 *
 * Fallback if the signing function itself is down (network error, 5xx): while
 * the preset is still unsigned the upload goes ahead unsigned and a warning is
 * logged, so a function outage does not stop people attaching files. A refusal
 * (401/403, the person is not signed in) never falls back. Set
 * VITE_CLOUDINARY_REQUIRE_SIGNED=true once the preset is switched to signed:
 * then any signing failure stops the upload with a clear message.
 */
async function signedUploadFields(uploadPreset, { video = false } = {}) {
  const requireSigned = import.meta.env.VITE_CLOUDINARY_REQUIRE_SIGNED === "true"
  const { data, error } = await supabase.functions.invoke("cloudinary-upload-sign", {
    body: video ? { uploadPreset, video: true } : { uploadPreset },
  })
  if (!error && data?.success && data.signature) {
    return {
      upload_preset: uploadPreset,
      api_key: data.api_key,
      timestamp: String(data.timestamp),
      signature: data.signature,
      // The 720p video rule, when the server signed one; it must be sent exactly as signed.
      ...(data.transformation ? { transformation: data.transformation } : {}),
    }
  }
  const status = error?.context?.status
  if (status === 401 || status === 403) {
    throw new Error("You need to be signed in to upload files.")
  }
  if (requireSigned) {
    throw new Error("Could not prepare the upload. Please try again in a moment.")
  }
  console.warn("cloudinary-upload-sign failed; uploading unsigned while the preset is still unsigned", error)
  return { upload_preset: uploadPreset }
}

/**
 * POST a FormData with upload progress (fetch cannot report it) and abort
 * support. Resolves to the parsed JSON body; rejects with an AbortError when
 * the signal fires.
 */
function postWithProgress(url, formData, { onProgress, signal } = {}) {
  // Where XMLHttpRequest is missing (Node, some tests), fall back to fetch: same answer, no progress.
  if (typeof XMLHttpRequest === "undefined") {
    return fetch(url, { method: "POST", body: formData, signal }).then(async (res) => {
      const body = await res.json().catch(() => null)
      if (res.ok && body) return body
      throw new Error(body?.error?.message || "Cloudinary upload failed")
    })
  }
  return new Promise((resolve, reject) => {
    const abortError = () => Object.assign(new Error("Upload cancelled"), { name: "AbortError" })
    if (signal?.aborted) return reject(abortError())
    const xhr = new XMLHttpRequest()
    xhr.open("POST", url)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total)
    }
    xhr.onload = () => {
      let body = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body)
      else reject(new Error(body?.error?.message || "Cloudinary upload failed"))
    }
    xhr.onerror = () => reject(new Error("Cloudinary upload failed"))
    xhr.onabort = () => reject(abortError())
    signal?.addEventListener("abort", () => xhr.abort(), { once: true })
    xhr.send(formData)
  })
}

export const storageService = {
  /**
   * Compresses and uploads an image to Cloudinary (formerly Supabase Storage).
   *Offloading media to Cloudinary eliminates Supabase Egress costs.
   */
  async uploadTaskAttachment(userId, taskId, file) {
    if (!userId || !taskId || !file)
      throw new Error("Missing required fields for upload.")

    // Switch to Cloudinary for all task attachments to save Supabase Egress
    return this.uploadToCloudinary(file)
  },

  async getSignedUrls(paths = []) {
    if (!paths || paths.length === 0) return []

    // Completely bypass Supabase to prevent Egress.
    // We assume all new paths are Cloudinary URLs (starting with http).
    // Old Supabase paths will be returned as-is (which may break them in the UI,
    // but this guarantees zero Supabase storage usage).
    return paths.map((path) => ({
      path: path,
      signedUrl: path.startsWith("http")
        ? path
        : "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", // Transparent pixel for old supabase images
    }))
  },

  async deleteAttachment(path) {
    if (!path) return

    // Completely bypass Supabase to prevent Egress.
    // We do not delete from Cloudinary client-side for security reasons without signatures.
    return true
  },

  /**
   * Upload a profile image (avatar/banner) for an employee to Cloudinary.
   */
  async uploadProfileImage(userId, kind, file) {
    if (!userId || !kind || !file)
      throw new Error("Missing required upload fields.")
    if (!["avatar", "banner"].includes(kind))
      throw new Error("Invalid upload kind.")

    // Redirect profile media to Cloudinary to save Supabase Egress
    return this.uploadToCloudinary(file)
  },

  async getSignedUrl(path, _expiresIn = 3600) {
    if (!path) return null

    // Completely bypass Supabase to prevent Egress.
    if (path.startsWith("http")) {
      return path
    }

    // Old Supabase images will return a transparent pixel to prevent Egress
    return "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="
  },

  /**
   * Upload an image directly to Cloudinary with a server-signed request (see signedUploadFields).
   */
  async uploadToCloudinary(file) {
    if (!file) throw new Error("No file provided.")

    // Shrink big photos in the browser first (GIF and SVG are left alone)
    const fileToUpload = await resizePhoto(file)

    if (usesLocalStorage()) return uploadToLocalStorage(fileToUpload, file.name)

    const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME
    const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET

    if (!cloudName || !uploadPreset) {
      throw new Error("Missing Cloudinary configuration in .env")
    }

    const formData = new FormData()
    formData.append("file", fileToUpload)
    for (const [key, value] of Object.entries(await signedUploadFields(uploadPreset))) {
      formData.append(key, value)
    }

    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
      {
        method: "POST",
        body: formData,
      },
    )

    if (!response.ok) {
      const errorData = await response.json()
      throw new Error(errorData?.error?.message || "Cloudinary upload failed")
    }

    const data = await response.json()
    return data.secure_url
  },

  /**
   * Upload any file — image or document — to Cloudinary, returning the
   * descriptor shape stored in log metadata.
   *
   * Images reuse uploadToCloudinary() so they still get compressed; everything
   * else goes to /auto/upload, which the same preset serves. Cloudinary
   * mangles the public id of raw uploads, so the original filename is carried in
   * the descriptor rather than parsed back out of the URL.
   */
  async uploadFileToCloudinary(file, { onProgress, signal } = {}) {
    if (!file) throw new Error("No file provided.")

    if (file.type?.startsWith("image/")) {
      const url = await this.uploadToCloudinary(file)
      return { url, name: file.name, type: file.type, bytes: file.size }
    }

    if (usesLocalStorage()) {
      const url = await uploadToLocalStorage(file, file.name)
      return { url, name: file.name, type: file.type || "", bytes: file.size }
    }

    const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME
    const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET

    if (!cloudName || !uploadPreset) {
      throw new Error("Missing Cloudinary configuration in .env")
    }

    const send = async (video) => {
      const formData = new FormData()
      formData.append("file", file)
      for (const [key, value] of Object.entries(await signedUploadFields(uploadPreset, { video }))) {
        formData.append(key, value)
      }
      return postWithProgress(`https://api.cloudinary.com/v1_1/${cloudName}/auto/upload`, formData, {
        onProgress,
        signal,
      })
    }

    // Small videos are shrunk to 720p by Cloudinary as they arrive. If Cloudinary
    // will not shrink this one (too big to process during the upload), send it
    // again as it is rather than fail.
    const shrink = shrinksOnUpload(file)
    let data
    try {
      data = await send(shrink)
    } catch (err) {
      if (!shrink || !/too large to process synchronously/i.test(err?.message || "")) throw err
      data = await send(false)
    }
    return {
      url: data.secure_url,
      name: file.name,
      type: file.type || "",
      bytes: data.bytes ?? file.size,
    }
  },
}
