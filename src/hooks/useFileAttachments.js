import { useCallback, useRef, useState } from "react";
import toast from "react-hot-toast";
import { storageService } from "../services/storageService";
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  isAllowedAttachment,
  isOverLimit,
  sizeLimitMessage,
} from "../utils/attachments";

/** A file already hosted, held as a pick that upload() hands back untouched. */
const linkedEntry = (descriptor) => ({
  file: { name: descriptor.name, type: descriptor.type || "", size: descriptor.bytes || 0 },
  preview: null,
  linked: { ...descriptor, linked: true },
});

/**
 * Owns the pick → validate → preview → upload cycle for file attachments.
 *
 * Files are held locally until `upload()` is called, so nothing reaches
 * Cloudinary for a form the user abandons. `upload()` returns the descriptors
 * to persist ({ url, name, type, bytes }).
 *
 * `maxBytes` overrides the per-kind limit (10 MB, 100 MB for video).
 * `uploadProgress` (0 to 1, null when idle) and `cancelUpload()` serve large
 * video uploads; a cancelled upload() rejects with an AbortError.
 * `maxBytes`, `anyType` and `uploadFile` let a caller with its own storage
 * (Bug Reports: a Supabase bucket, 50 MB, any type) keep the same cycle.
 *
 * `initial` holds files already hosted (an edited product's photos), as
 * `addLinked` would: shown at once, handed back by upload() untouched.
 */
export function useFileAttachments({
  max = MAX_ATTACHMENTS,
  maxBytes = null,
  anyType = false,
  uploadFile = (file, opts) => storageService.uploadFileToCloudinary(file, opts),
  initial = null,
} = {}) {
  // [{ file, preview, linked? }]
  const [files, setFiles] = useState(() => (initial ?? []).filter((d) => d?.url).slice(0, max).map(linkedEntry));
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const abortRef = useRef(null);

  // Validation runs outside the state updater — toasts and createObjectURL are
  // side effects, and React double-invokes updaters in StrictMode.
  const addFiles = useCallback(
    (picked) => {
      const incoming = Array.from(picked || []);
      if (!incoming.length) return;

      const room = max - files.length;
      if (room <= 0) {
        toast.error(`You can attach at most ${max} files.`);
        return;
      }

      const accepted = [];
      for (const file of incoming.slice(0, room)) {
        if (!anyType && !isAllowedAttachment(file)) {
          toast.error(`${file.name} is not a supported file type.`);
          continue;
        }

        if (isOverLimit(file, maxBytes ?? undefined)) {
          toast.error(`${file.name}: ${sizeLimitMessage(file, maxBytes ?? undefined)}.`);
          continue;
        }
        accepted.push({
          file,
          preview: file.type.startsWith("image/")
            ? URL.createObjectURL(file)
            : null,
        });
      }

      if (incoming.length > room) {
        toast.error(`Only ${max} files allowed — the rest were skipped.`);
      }
      if (accepted.length) setFiles((prev) => [...prev, ...accepted]);
    },
    [files.length, max, maxBytes, anyType],
  );

  /**
   * Holds an already-hosted file (a brochure from the library) without
   * uploading it. It shows in `files` like any other pick, but upload() hands
   * back its descriptor untouched � `linked: true`, same as picking an
   * existing SOR file.
   */
  const addLinked = useCallback(
    (descriptor) => {
      if (!descriptor?.url) return;
      if (files.length >= max) {
        toast.error(`You can attach at most ${max} files.`);
        return;
      }
      if (files.some((f) => f.linked?.url === descriptor.url)) return;
      setFiles((prev) => [...prev, linkedEntry(descriptor)]);
    },
    [files, max],
  );

  const removeFile = useCallback((index) => {
    setFiles((prev) => {
      const next = [...prev];
      if (next[index]?.preview) URL.revokeObjectURL(next[index].preview);
      next.splice(index, 1);
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    setFiles((prev) => {
      prev.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
      return [];
    });
  }, []);

  /** Uploads everything held and resolves to the descriptors. Throws on failure. */
  const upload = useCallback(async () => {
    if (files.length === 0) return [];
    setIsUploading(true);
    setUploadProgress(0);
    const controller = new AbortController();
    abortRef.current = controller;
    const fractions = files.map(() => 0);
    const report = (i) => (fraction) => {
      fractions[i] = fraction;
      setUploadProgress(fractions.reduce((a, b) => a + b, 0) / fractions.length);
    };
    try {
      return await Promise.all(
        files.map((f, i) => {
          if (f.linked) {
            fractions[i] = 1;
            return f.linked;
          }
          return uploadFile(f.file, { onProgress: report(i), signal: controller.signal });
        }),
      );
    } finally {
      abortRef.current = null;
      setIsUploading(false);
      setUploadProgress(null);
    }
  }, [files, uploadFile]);

  /** Stops an upload in progress. */
  const cancelUpload = useCallback(() => abortRef.current?.abort(), []);

  /** Pulls files out of a paste event. Returns true when it handled the paste. */
  const addFromPaste = useCallback(
    (event) => {
      const pasted = Array.from(event.clipboardData?.items || [])
        .filter((it) => it.kind === "file")
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (!pasted.length) return false;
      event.preventDefault();
      addFiles(pasted);
      return true;
    },
    [addFiles],
  );

  return { files, isUploading, uploadProgress, cancelUpload, addFiles, addLinked, addFromPaste, removeFile, clear, upload, max, maxBytes: maxBytes ?? MAX_ATTACHMENT_BYTES, anyType };
}
