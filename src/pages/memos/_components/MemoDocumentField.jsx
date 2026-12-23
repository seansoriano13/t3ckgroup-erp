import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { FileText, Trash2, Upload } from "lucide-react";
import MemoDocument from "@/components/memos/MemoDocument";
import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { RequiredMark } from "@/components/ui/RequiredMark";
import { cn } from "@/lib/utils";
import { isPictureFile, memoFileProblem, memoService } from "@/services/memoService";

const ACCEPT = ".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * The document half of the Memo form: drop or choose a Word or PDF file, then see the pages as everyone
 * will. `file` is the picked one, `stored` the current Version when editing. A picture dropped here goes to
 * `onPictures`. `required` is false once the Memo has something else to read.
 */
export default function MemoDocumentField({ file, stored, onPick, onRemove, onPictures, onStatus, invalid, disabled, required = true }) {
  const [over, setOver] = useState(false);
  const storedPath = file ? null : stored?.pdf_path;
  const storedBlob = useQuery({
    queryKey: ["memoDocument", storedPath],
    queryFn: () => memoService.documentBlob(storedPath),
    enabled: !!storedPath,
    staleTime: Infinity,
  });
  const blob = file ?? storedBlob.data ?? null;
  const name = file?.name ?? stored?.pdf_name ?? "";

  const pick = (files) => {
    if (!files[0] || disabled) return;
    if (files.every(isPictureFile)) {
      onPictures(files);
      return;
    }
    const problem = memoFileProblem(files[0]);
    if (problem) {
      toast.error(problem);
      return;
    }
    onStatus?.("loading");
    onPick(files[0]);
  };

  const dropProps = {
    onDragOver: (e) => {
      e.preventDefault();
      if (!disabled) setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e) => {
      e.preventDefault();
      setOver(false);
      pick([...e.dataTransfer.files]);
    },
  };

  if (!file && !stored?.pdf_path) {
    return (
      <div
        {...dropProps}
        className={cn(
          "m-4 flex min-h-64 flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-dashed bg-card p-6 text-center transition-colors sm:m-6",
          over ? "border-ring bg-muted" : invalid ? "border-destructive" : "border-mauve-8",
        )}
      >
        <FileText size={32} strokeWidth={1.5} className="text-muted-foreground" aria-hidden="true" />
        <div className="space-y-1">
          <p className="flex items-center justify-center gap-1 text-base font-semibold text-foreground">
            Memo document {required && <RequiredMark />}
          </p>
          <p className="max-w-xs text-sm text-muted-foreground">
            {required
              ? "Drop a Word (.docx) or PDF file here, or add pictures below. A Memo needs at least one of them."
              : "Optional. Drop a Word (.docx) or PDF file here."}
          </p>
        </div>
        <FileInput accept={ACCEPT} onFiles={pick} disabled={disabled}>
          <Upload size={14} /> Choose a file
        </FileInput>
        {invalid && <p className="text-xs text-red-11">Choose the Memo document or add a picture.</p>}
      </div>
    );
  }

  return (
    <div {...dropProps} className={cn("flex min-h-0 flex-1 flex-col", over && "bg-mauve-5")}>
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-4 py-2">
        <FileText size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{name}</span>
        <FileInput accept={ACCEPT} onFiles={pick} disabled={disabled} size="sm">
          Replace
        </FileInput>
        <Button type="button" variant="ghost" size="icon-sm" disabled={disabled} aria-label={`Remove ${name}`} title="Remove" onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      <div className="min-h-0 flex-1 p-4 sm:p-6 lg:overflow-y-auto lg:overscroll-contain">
        {blob && (
          <MemoDocument key={file ? `${file.name}:${file.size}:${file.lastModified}` : storedPath} blob={blob} name={name} onStatus={onStatus} />
        )}
        {storedBlob.isError && !file && (
          <p className="py-12 text-center text-sm text-muted-foreground">The current document could not be opened. You can replace it.</p>
        )}
      </div>
    </div>
  );
}
