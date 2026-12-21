// The Files line of the Your move panel (a Purchasing request, Dec 21): which files the IPAS already
// holds and which required ones are still missing, so the ERP can be checked against Odoo and
// nothing is uploaded twice. It starts folded into one line ("Files: 6 attached, 2 missing")
// with the missing names under it; a tap opens the list. Display only: files are added and
// removed where they live. Opening a file is the same link the record's own sections use.

import { useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Paperclip } from "lucide-react";

import Reveal from "@/components/record/Reveal";
import { AttachmentList } from "@/components/ui/Attachments";
import { Button } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { cn } from "@/lib/utils";
import { ipasChatService } from "@/services/ipasChatService";
import { ipasMessagesKey } from "../ipasKeys";
import { filesSummary, panelFiles } from "./panelFiles";

const shortDay = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

function FileLine({ file, groupTitle }) {
  // What it belongs to (unless the group already says it), who added it and when, in one small line.
  const liner = [file.belongsTo !== groupTitle ? file.belongsTo : null, file.by, file.at ? shortDay(file.at) : null].filter(Boolean).join(" · ");
  return (
    <li className="min-w-0 py-1.5" data-testid="ipas-move-file">
      <div className="flex min-w-0 items-center gap-2">
        {file.attachment ? (
          <AttachmentList compact attachments={[file.attachment]} className="min-w-0" />
        ) : (
          <ExternalLink href={file.url} className="inline-flex min-w-0 items-center gap-1 text-[13px] font-medium text-foreground underline underline-offset-2">
            <Paperclip size={12} aria-hidden="true" className="shrink-0 text-muted-foreground" />
            <span className="truncate">{file.name}</span>
          </ExternalLink>
        )}
        {file.required && <span className="shrink-0 text-[11px] text-muted-foreground">Required</span>}
      </div>
      {liner && (
        <p className="truncate pl-4 text-[11px] text-muted-foreground" title={liner}>
          {liner}
        </p>
      )}
    </li>
  );
}

function MissingLine({ label }) {
  return (
    <li className="flex min-w-0 items-center gap-2 py-1.5" data-testid="ipas-move-file-missing">
      <span className="truncate pl-4 text-[13px] text-muted-foreground">{label}</span>
      <span className="shrink-0 text-[11px] font-medium text-red-11">Missing</span>
    </li>
  );
}

export default function YourMoveFiles({ ipas, digest }) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  // The same read the History's Files list makes, so the two share one cache entry.
  const { data: chatFiles } = useQuery({
    queryKey: [...ipasMessagesKey(ipas?.id), "files"],
    queryFn: () => ipasChatService.listAttachments(ipas.id),
    enabled: Boolean(ipas?.id),
  });
  const files = useMemo(() => panelFiles({ ipas, digest, chatFiles: chatFiles ?? [] }), [ipas, digest, chatFiles]);
  const hasList = files.groups.length > 0;

  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="ipas-move-files">
      {hasList ? (
        <Button
          type="button"
          variant="ghost"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className="-mx-2 h-auto w-[calc(100%+1rem)] min-w-0 justify-start gap-2 rounded-lg px-2 py-1.5 text-left font-normal whitespace-normal"
        >
          <Paperclip size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 text-sm font-semibold text-foreground" data-testid="ipas-move-files-summary">
            {filesSummary(files)}
          </span>
          <ChevronRight
            size={16}
            aria-hidden="true"
            className={cn("shrink-0 text-muted-foreground transition-transform duration-200 ease-out-expo", open && "rotate-90")}
          />
        </Button>
      ) : (
        <p className="flex items-center gap-2 text-sm font-semibold text-foreground" data-testid="ipas-move-files-summary">
          <Paperclip size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          {filesSummary(files)}
        </p>
      )}
      {files.missing.length > 0 && (
        <div className="mt-0.5 pl-6 text-xs text-red-11" data-testid="ipas-move-files-missing">
          <p>Missing:</p>
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4" aria-label="Missing files">
            {files.missing.map((label) => (
              <li key={label} className="break-words">
                {label}
              </li>
            ))}
          </ul>
        </div>
      )}
      {hasList && (
        <Reveal open={open} id={panelId} className="pl-6 pt-1">
          {files.groups.map((group) => (
            <section key={group.key} className="mt-2" aria-label={group.title} data-testid={`ipas-move-files-${group.key}`}>
              <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{group.title}</h4>
              <ul className="divide-y divide-border">
                {group.files.map((file) => (
                  <FileLine key={file.key} file={file} groupTitle={group.title} />
                ))}
                {group.missing.map((label) => (
                  <MissingLine key={`missing:${label}`} label={label} />
                ))}
              </ul>
            </section>
          ))}
        </Reveal>
      )}
    </div>
  );
}
