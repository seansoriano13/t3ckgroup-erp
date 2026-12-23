import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, FileText, Upload, X } from "lucide-react";

import StatusBadge from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { ACCREDITATION_ACCEPT } from "@/constants/accreditation";
import { STATUS_THEME } from "@/constants/statusTheme";
import { cn } from "@/lib/utils";
import { accreditationSupplierService as service } from "@/services/accreditationSupplierService";
import { formatBytes } from "@/utils/attachments";
import { formatDateWith } from "@/utils/formatDate";

// A file the link cannot open (group 2) shows its size and the day it was sent, to tell it apart.
const fileLine = ({ file, can_open }) =>
  can_open
    ? file.name
    : `${file.name} · ${formatBytes(file.size)} · ${formatDateWith(file.uploaded_at, { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" })}`;

const MARKS = {
  added: { icon: Check, className: "border-green-9 bg-green-9 text-white dark:text-black" },
  resend: { icon: X, className: "border-red-9 bg-red-3 text-red-11" },
  missing: { icon: Upload, className: "border-dashed border-red-9 text-red-11" },
  empty: { icon: FileText, className: "border-dashed border-mauve-8 text-muted-foreground" },
};

/** The tag beside the name: green once the file is in, so a finished paper is told apart at a glance. */
function PaperTag({ state, expired, required }) {
  if (state === "added") {
    return (
      <StatusBadge theme={STATUS_THEME.GREEN}>
        <Check aria-hidden size={11} strokeWidth={3} className="mr-1" />
        File added
      </StatusBadge>
    );
  }
  if (state === "resend") return <StatusBadge theme={STATUS_THEME.RED} label={expired ? "Expired" : "Send again"} />;
  if (state === "missing") return <StatusBadge theme={STATUS_THEME.RED} label="Still missing" />;
  return required ? null : <span className="text-xs text-muted-foreground">Optional</span>;
}

/**
 * One paper on the supplier page: what it is, whether its file is in and, on a paper that expires, its
 * expiry date. `note` is the reviewer's remarks on a Returned paper (#1549). `resend`: this file is still
 * the old one of a Returned or Expired paper; on an Expired one it also keeps its date (#1553).
 */
export default function SupplierPaper({ id, token, paper, note, resend = false, expired = false, missing = false, onChanged }) {
  const [error, setError] = useState(null);
  const file = paper.file;
  const dateLocked = resend && expired;
  const state = resend ? "resend" : file ? "added" : missing ? "missing" : "empty";
  const { icon: Mark, className: markClass } = MARKS[state];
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
    <li id={id} className="flex scroll-mt-6 gap-3.5 px-3.5 py-4 sm:px-4" data-testid={`paper-${paper.label}`} data-state={state}>
      <span key={state} aria-hidden className={cn("grid size-9 shrink-0 place-items-center border-[1.5px] duration-200 animate-in zoom-in-75", markClass)}>
        <Mark size={17} strokeWidth={2.25} />
      </span>
      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <div className="min-w-0 flex-1 max-sm:basis-full">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <p className="text-sm font-semibold text-foreground">{paper.label}</p>
              <PaperTag state={state} expired={expired} required={paper.required} />
            </div>
            <p className="text-[13px] break-all text-muted-foreground">{file ? fileLine(paper) : paper.can_edit ? "No file yet" : "Not sent"}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {file && paper.can_open && (
              <Button type="button" variant="ghost" className="h-9 rounded-none px-3" disabled={view.isPending} onClick={() => view.mutate()}>
                View
              </Button>
            )}
            {paper.can_edit && (
              <FileInput
                accept={ACCREDITATION_ACCEPT}
                disabled={upload.isPending}
                variant={state === "added" ? "ghost" : "outline"}
                className="h-9 rounded-none px-3 font-semibold"
                onFiles={([picked]) => upload.mutate(picked)}
              >
                {state !== "added" && <Upload />}
                {upload.isPending ? "Uploading…" : file ? "Replace file" : "Choose file"}
              </FileInput>
            )}
          </div>
        </div>
        {note && (
          <p className="border border-red-7 bg-red-2 px-3 py-2 text-sm text-foreground">
            <span className="font-bold">What to fix: </span>
            <span className="break-words">{note}</span>
          </p>
        )}
        {paper.expires && file && (
          <div className="space-y-1.5">
            <Input
              type="date"
              label="Expiry date"
              containerClassName="rounded-none bg-background sm:w-56"
              disabled={!paper.can_edit || dateLocked}
              // A replaced file brings its own date.
              key={file.uploaded_at}
              defaultValue={file.expiry_date ?? ""}
              // Saved on leaving the field, so typing a year is not sent digit by digit.
              onBlur={(e) => {
                if (e.target.value !== (file.expiry_date ?? "")) expiry.mutate(e.target.value);
              }}
            />
            {!dateLocked && paper.can_edit && (
              <p className={cn("text-xs", file.expiry_date ? "text-muted-foreground" : "font-semibold text-destructive")}>
                {file.expiry_date
                  ? "If you replace the file, enter its expiry date again."
                  : "Enter the expiry date of this file. A replaced file needs its date entered again."}
              </p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-[13px] font-semibold text-destructive">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}
