import toast from "react-hot-toast";
import { Paperclip, Trash2, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { PACKING_FILE_ACCEPT, checkPackingFile } from "@/utils/packingFiles";

/**
 * The supplier's Packing List files on a Transmittal (#1535, spec #1534): each file by name, opening on
 * click, with its own remove button, and one Add that takes several files at once. PDF, JPG or PNG of
 * 50 MB or less; a file that isn't says why in a toast and is left out.
 *
 *   files     `[{ key, fileName }]`
 *   canChange false hides Add and Remove (a reader can only open)
 *   onAdd     `(files: File[]) => void`, the files that passed the check
 *   onRemove  `(file) => void`, one file at a time
 *   onOpen    `(file) => void`; left out for files not saved yet
 *   footer    a React node shown under the list, above Add (the IPAS suggestions)
 */
export default function PackingListFiles({ files = [], canChange, busy = false, onAdd, onRemove, onOpen, footer }) {
  const pick = (picked) => {
    const good = [];
    for (const file of picked) {
      const problem = checkPackingFile(file);
      if (problem) toast.error(problem);
      else good.push(file);
    }
    if (good.length > 0) onAdd(good);
  };

  return (
    <div className="space-y-2 text-[13px]" data-testid="packing-list-files">
      {files.length === 0 ? (
        <p className="text-muted-foreground">{canChange ? "No Packing List files yet." : "No Packing List files."}</p>
      ) : (
        <ul className="space-y-1">
          {files.map((file) => (
            <li key={file.key} className="flex items-center justify-between gap-2" data-testid="packing-list-file">
              <span className="flex min-w-0 items-center gap-1.5">
                <Paperclip size={12} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                {onOpen ? (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto min-w-0 justify-start truncate p-0 font-medium"
                    onClick={() => onOpen(file)}
                    aria-label={`Open ${file.fileName}`}
                  >
                    {file.fileName}
                  </Button>
                ) : (
                  <span className="truncate">{file.fileName}</span>
                )}
                {file.note && <span className="shrink-0 text-muted-foreground">· {file.note}</span>}
              </span>
              {canChange && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemove(file)}
                  disabled={busy}
                  aria-label={`Remove ${file.fileName}`}
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {footer}
      {canChange && (
        <FileInput accept={PACKING_FILE_ACCEPT} multiple disabled={busy} onFiles={pick} variant="outline" size="sm" aria-label="Add Packing List files">
          <Upload size={14} />
          {files.length > 0 ? "Add more" : "Add files"}
        </FileInput>
      )}
    </div>
  );
}
