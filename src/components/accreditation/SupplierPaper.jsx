import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { ACCREDITATION_ACCEPT } from "@/constants/accreditation";
import { accreditationSupplierService as service } from "@/services/accreditationSupplierService";

/**
 * One paper on the supplier page: what it is, whether it is required, the file sent for it and, on a
 * paper that expires, its expiry date. `note` is the reviewer's note on a Returned paper (#1549).
 */
export default function SupplierPaper({ token, paper, note, onChanged }) {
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
      <p className="break-all text-xs text-muted-foreground">{file ? file.name : "No file yet"}</p>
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
        {file && (
          <Button type="button" variant="ghost" disabled={view.isPending} onClick={() => view.mutate()}>
            View
          </Button>
        )}
      </div>
      {paper.expires && file && (
        <Input
          type="date"
          label="Expiry date"
          disabled={!paper.can_edit}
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
