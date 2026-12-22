/**
 * Attachment UI — the pending strip shown while composing, the picker button,
 * and the uploaded files as rendered on a saved record. Descriptor shape and
 * limits live in utils/attachments; pick/upload state lives in
 * hooks/useFileAttachments.
 */

import { fillStyleFromPercent } from "@/utils/progressFill";
import { FileInput } from "./FileInput";
import { Button } from "./button";
import { cn } from "@/lib/utils";
import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Paperclip, X } from "lucide-react";
import {
  formatBytes,
  isImageAttachment,
  toDescriptor,
  ALLOWED_EXTENSIONS_STRING,
} from "../../utils/attachments";
import { cloudinaryThumb } from "../../lib/cloudinaryThumb";
import { privateFileService, isPrivateFile } from "../../services/privateFileService";

/** An already-hosted image (a linked file) previews from its own address. */
const previewOf = (f) => f.preview ?? (f.linked?.type?.startsWith("image/") ? cloudinaryThumb(f.linked.url, { width: 112, height: 112 }) : null);

/** Files chosen but not yet uploaded, and already-hosted ones held beside them. */
export function AttachmentPreviews({ files, onRemove, disabled }) {
  if (!files.length) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {files.map((f, i) => (
        <div
          key={`${f.file.name}-${i}`}
          className="relative group rounded-lg overflow-hidden border border-border bg-muted/40"
        >
          {previewOf(f) ? (
            <img
              src={previewOf(f)}
              alt={f.file.name}
              className="w-14 h-14 object-cover"
            />
          ) : (
            <div className="w-14 h-14 flex flex-col items-center justify-center gap-0.5 px-1" title={f.file.name}>
              <FileText size={16} className="text-muted-foreground shrink-0" />
              <span className="text-[8px] font-bold text-muted-foreground truncate w-full text-center">
                {f.file.name}
              </span>
            </div>
          )}
          <button
            type="button"
            title={`Remove ${f.file.name}`}
            disabled={disabled}
            onClick={() => onRemove(i)}
            className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity disabled:hidden"
          >
            <X size={14} className="text-white" />
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * Progress of an upload in flight, with a way to stop it. Shows nothing when
 * `progress` is null (idle). `attachments` is the useFileAttachments state.
 */
export function UploadProgress({ attachments, className = "" }) {
  const progress = attachments?.uploadProgress;
  if (progress === null || progress === undefined) return null;
  const percent = Math.round(progress * 100);
  return (
    <div className={`flex items-center gap-2 ${className}`} role="status" aria-live="polite">
      <div
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Upload progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="h-full w-full origin-left bg-primary transition-transform duration-100 ease-out" style={fillStyleFromPercent(percent)} />
      </div>
      <span className="w-9 text-right text-[10px] font-bold tabular-nums text-muted-foreground">{percent}%</span>
      <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={attachments.cancelUpload}>
        Cancel
      </Button>
    </div>
  );
}

/**
 * Full-width dashed picker with the preview strip above it — for forms, where
 * attaching is a labelled step rather than an icon next to a message box.
 */
export function AttachmentField({
  label = "Attachments",
  hint,
  attachments,
  disabled,
  // Extra classes for the caption, e.g. "pl-1" to line up with FieldBox captions above it.
  labelClassName,
}) {
  const inputRef = useRef(null);
  const { files, addFiles, removeFile, max, maxBytes, anyType } = attachments;
  const isFull = files.length >= max;

  return (
    <div>
      <label className={cn("block text-[11px] font-bold text-muted-foreground mb-1.5 uppercase tracking-wider", labelClassName)}>
        {label}
      </label>

      <FileInput
        ref={inputRef}
        multiple
        accept={anyType ? undefined : ALLOWED_EXTENSIONS_STRING}
        onFiles={addFiles}
      />

      {files.length > 0 && (
        <div className="mb-2">
          <AttachmentPreviews
            files={files}
            onRemove={removeFile}
            disabled={disabled}
          />
        </div>
      )}

      <button
        type="button"
        disabled={disabled || isFull}
        onClick={() => inputRef.current?.open()}
        className="w-full py-3 border-2 border-dashed border-border rounded-xl flex items-center justify-center gap-2 text-xs font-bold text-muted-foreground hover:border-primary hover:text-primary hover:bg-primary/5 transition-[color,background-color,border-color] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      >
        <Paperclip size={14} />
        {isFull ? `Maximum ${max} files attached` : "Attach files"}
      </button>

      <UploadProgress attachments={attachments} className="mt-2" />

      {/* The hint reads at the same size and shade as the hints under other fields. */}
      <p className="mt-1.5 text-xs text-muted-foreground">
        {hint ||
          `Optional — up to ${max} files, ${formatBytes(maxBytes)} each. Images, documents, and short videos.`}
      </p>
    </div>
  );
}

/** A file's link; a private file whose link is still being signed, or that the caller may not open, has none. */
function FileLink({ href, children, ...rest }) {
  if (!href) {
    const { className = "", title } = rest;
    return <span title={title} className={`${className} opacity-60`}>{children}</span>;
  }
  return <a href={href} {...rest}>{children}</a>;
}

function AttachmentFiles({ files, className = "", compact = false }) {

  if (compact) {
    return (
      <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
        {files.map((f) => (
          <FileLink
            key={f.path || f.url}
            href={f.url}
            target="_blank"
            rel="noopener noreferrer"
            title={f.name}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 max-w-[130px] px-1.5 py-0.5 rounded-md border border-border bg-muted/50 hover:bg-muted transition-colors"
          >
            <Paperclip size={10} className="text-muted-foreground shrink-0" />
            <span className="text-[10px] font-bold text-foreground truncate">
              {f.name}
            </span>
          </FileLink>
        ))}
      </div>
    );
  }

  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {files.map((f) =>
        isImageAttachment(f) && f.url ? (
          <FileLink
            key={f.path || f.url}
            href={f.url}
            target="_blank"
            rel="noopener noreferrer"
            title={f.name}
            className="block rounded-xl overflow-hidden border border-border hover:opacity-90 transition-opacity"
          >
            <img
              src={cloudinaryThumb(f.url, { width: 320 })}
              alt={f.name}
              loading="lazy"
              className="max-w-[160px] max-h-[160px] object-cover"
            />
          </FileLink>
        ) : (
          <FileLink
            key={f.path || f.url}
            href={f.url}
            target="_blank"
            rel="noopener noreferrer"
            title={f.name}
            className="inline-flex items-center gap-2 max-w-[240px] px-2.5 py-1.5 rounded-xl border border-border bg-muted/40 hover:bg-muted/70 transition-colors"
          >
            <FileText size={14} className="text-muted-foreground shrink-0" />
            <span className="text-xs font-semibold text-foreground truncate">
              {f.name}
            </span>
            {f.bytes ? (
              <span className="text-[10px] font-bold text-muted-foreground shrink-0">
                {formatBytes(f.bytes)}
              </span>
            ) : null}
          </FileLink>
        ),
      )}
    </div>
  );
}

/** Private files get a fresh short-lived link; it is minted when the list shows and again after it is stale. */
function SignedAttachmentList({ files, ...props }) {
  const paths = files.filter(isPrivateFile).map((f) => f.path).join("|");
  const { data } = useQuery({
    queryKey: ["privateFileUrls", paths],
    queryFn: () => privateFileService.withUrls(files),
    staleTime: 4 * 60 * 1000,
    gcTime: 5 * 60 * 1000,
  });
  return <AttachmentFiles files={data || files} {...props} />;
}

/**
 * Uploaded attachments on a saved record. `compact` renders name-only chips for
 * table cells; the default renders image thumbnails inline. A file kept in a
 * private bucket (`path` instead of `url`) is opened through a short-lived signed link.
 */
export function AttachmentList({ attachments, className = "", compact = false }) {
  const files = (attachments || []).map(toDescriptor).filter(Boolean);
  if (!files.length) return null;
  const props = { className, compact };
  return files.some(isPrivateFile) ? (
    <SignedAttachmentList files={files} {...props} />
  ) : (
    <AttachmentFiles files={files} {...props} />
  );
}
