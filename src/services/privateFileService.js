import { supabase } from "../lib/supabase"
import { resizePhoto } from "../utils/resizePhoto"

/**
 * Private files (#1620). HR attachments (leave, offset, undertime, overtime), and later Memo PDFs and
 * Compliance Requirement certificates, are not public links: they sit in a private Supabase bucket and the
 * row keeps only { path, bucket, name, type, bytes }. Whoever may read the record gets a short-lived signed
 * link each time the file is opened; the bucket's read rule follows the record's own read rule.
 */
export const HR_ATTACHMENTS_BUCKET = "hr-attachments"

/** How long an opened file's link works, in seconds. */
export const SIGNED_URL_TTL = 10 * 60

/** Keeps letters, digits, dots, dashes and underscores; everything else becomes "_". */
const safeFileName = (name) => (name || "file").replace(/[^A-Za-z0-9._-]/g, "_")

/** True for a descriptor that points into a private bucket instead of at a public link. */
export const isPrivateFile = (descriptor) => Boolean(descriptor?.path && !descriptor?.url)

export const privateFileService = {
  /**
   * Uploads one file under `<folder>/<uuid>-<name>` and returns the descriptor to store on the row.
   * Photos are shrunk first, like every other upload, unless `keepSize`. `folder` is the applicant's employee id.
   */
  async upload(bucket, folder, file, { onProgress, signal, keepSize = false } = {}) {
    if (!bucket || !folder || !file) throw new Error("Missing required fields for upload.")
    if (signal?.aborted) throw Object.assign(new Error("Upload cancelled"), { name: "AbortError" })

    const fileToUpload = keepSize ? file : await resizePhoto(file)
    const path = `${folder}/${crypto.randomUUID()}-${safeFileName(file.name)}`

    const { error } = await supabase.storage.from(bucket).upload(path, fileToUpload, {
      contentType: file.type || "application/octet-stream",
      upsert: false,
    })
    if (error) throw new Error(error.message)
    onProgress?.(1)

    return { path, bucket, name: file.name, type: file.type || "", bytes: fileToUpload.size ?? file.size }
  },

  /** An `uploadFile` for useFileAttachments that stores HR attachments for `employeeId`. */
  hrUploader(employeeId) {
    return (file, opts) => this.upload(HR_ATTACHMENTS_BUCKET, employeeId, file, opts)
  },

  /**
   * Returns the descriptors with a fresh signed `url` on each private one; public ones pass through.
   * A file the caller may not read comes back with `url: null`.
   */
  async withUrls(descriptors = [], expiresIn = SIGNED_URL_TTL) {
    const list = descriptors || []
    const byBucket = new Map()
    list.forEach((d) => {
      if (!isPrivateFile(d)) return
      const bucket = d.bucket || HR_ATTACHMENTS_BUCKET
      byBucket.set(bucket, [...(byBucket.get(bucket) || []), d.path])
    })

    const signed = new Map()
    for (const [bucket, paths] of byBucket) {
      const { data, error } = await supabase.storage.from(bucket).createSignedUrls(paths, expiresIn)
      if (error) throw new Error(error.message)
      ;(data || []).forEach((row) => signed.set(`${bucket}/${row.path}`, row.signedUrl || null))
    }

    return list.map((d) =>
      isPrivateFile(d) ? { ...d, url: signed.get(`${d.bucket || HR_ATTACHMENTS_BUCKET}/${d.path}`) ?? null } : d,
    )
  },
}
