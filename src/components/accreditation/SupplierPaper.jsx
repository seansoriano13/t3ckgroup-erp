import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { ACCREDITATION_ACCEPT } from "@/constants/accreditation";
import { accreditationSupplierService as service } from "@/services/accreditationSupplierService";
import { formatBytes } from "@/utils/attachments";
import { formatDateWith } from "@/utils/formatDate";

// A file the link cannot open (group 2) shows its size and the day it was sent, to tell it apart.
const fileLine = ({ file, can_open }) =>
  can_open
    ? file.name
    : `${file.name} · ${formatBytes(file.size)} · ${formatDateWith(file.uploaded_at, { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" })}`;

/**
 * One paper on the supplier page: what it is, whether it is required, the file sent for it and, on a
 * paper that expires, its expiry date. `note` is the reviewer's note on a Returned paper (#1549).
 * `dateLocked`: the file of an Expired paper not yet replaced keeps its date (#1553).
 */
export default function SupplierPaper({ token, paper, note, dateLocked = false, onChanged }) {
  const [error, setError] = useState(null);
  const file = paper.file;
  const fail = (e) => setError(e.message);
  const upload = useMutation({
    mutationFn: (picked) => service.upload(token, paper.id, picked),
    onMutate: () => setError(null),
    onSuccess: onChanged,
    onError: fail,
  });
  const expiry = useMutation({
    mutationFn: (date) => service.setExpiry(token, paper.id, date),
    onMutate: () => setError(null),
    onSuccess: onChanged,
    onError: fail,
  });
  const view = useMutation({
    mutationFn: () => service.openUrl(token, paper.id),
    onMutate: () => setError(null),
    onSuccess: (url) => window.open(url, "_blank", "noopener,noreferrer"),
    onError: fail,
  });

  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3" data-testid={`paper-${paper.label}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-semibold text-foreground">{paper.label}</p>
        <span className={`text-xs font-semibold ${paper.required ? "text-destructive" : "text-muted-foreground"}`}>
          {paper.required ? "Required" : "Optional"}
        </span>
      </div>
      {note && (
        <p className="text-sm text-foreground">
          <span className="font-semibold text-destructive">Needs fix: </span>
          <span>{note}</span>
        </p>
      )}
      <p className="break-all text-xs text-muted-foreground">{file ? fileLine(paper) : "No file yet"}</p>
      <div className="flex flex-wrap items-center gap-2">
        {paper.can_edit && (
          <FileInput
            accept={ACCREDITATION_ACCEPT}
            disabled={upload.isPending}
            onFiles={([picked]) => upload.mutate(picked)}
          >
            {upload.isPending ? "Uploading..." : file ? "Replace file" : "Choose file"}
          </FileInput>
        )}
        {file && paper.can_open && (
          <Button type="button" variant="ghost" disabled={view.isPending} onClick={() => view.mutate()}>
            View
          </Button>
        )}
      </div>
      {paper.expires && file && !dateLocked && paper.can_edit && (
        <p className={`text-xs ${file.expiry_date ? "text-muted-foreground" : "font-semibold text-destructive"}`}>
          {file.expiry_date
            ? "If you replace the file, enter its expiry date again."
            : "Enter the expiry date of this file. A replaced file needs its date entered again."}
        </p>
      )}
      {paper.expires && file && (
        <Input
          type="date"
          label="Expiry date"
          disabled={!paper.can_edit || dateLocked}
          // A replaced file brings its own date.
          key={file.uploaded_at}
          defaultValue={file.expiry_date ?? ""}
          // Saved on leaving the field, so typing a year is not sent digit by digit.
          onBlur={(e) => {
            if (e.target.value !== (file.expiry_date ?? "")) expiry.mutate(e.target.value);
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-xs font-semibold text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}
