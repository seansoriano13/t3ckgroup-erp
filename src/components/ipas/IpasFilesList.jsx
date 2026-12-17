import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Paperclip } from "lucide-react";

import { AttachmentList } from "../ui/Attachments";
import { ExternalLink } from "../ui/external-link";
import { ipasChatService } from "../../services/ipasChatService";
import { buildIpasFileList } from "../../utils/ipasFileList";
import { formatDate } from "../../utils/formatDate.js";
import { ipasMessagesKey } from "./ipasKeys";

/** One file: its name opens it, and one liner says what it belongs to, who added it and when. */
function FileRow({ file }) {
  const liner = [file.belongsTo, file.by, file.at ? formatDate(file.at) : null].filter(Boolean).join(" · ");
  return (
    <li className="flex min-w-0 flex-col gap-0.5 py-2 text-sm" data-testid="ipas-files-row">
      {file.attachment ? (
        <AttachmentList compact attachments={[file.attachment]} />
      ) : (
        <ExternalLink href={file.url} className="inline-flex min-w-0 max-w-full items-center gap-1 font-medium text-foreground underline underline-offset-2">
          <Paperclip size={12} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{file.name}</span>
        </ExternalLink>
      )}
      <span className="truncate text-xs text-muted-foreground" title={liner}>{liner}</span>
    </li>
  );
}

/**
 * Every file on the IPAS in one read-only list (#1606), grouped, newest first. Files are added and
 * removed where they live; this only lists what the IPAS holds now. The Chat's files come from one
 * read of the messages that carry attachments. What the database won't show the caller is not here.
 */
export default function IpasFilesList({ ipas }) {
  const { data: chatFiles, isError: chatFailed } = useQuery({
    queryKey: [...ipasMessagesKey(ipas?.id), "files"],
    queryFn: () => ipasChatService.listAttachments(ipas.id),
    enabled: Boolean(ipas?.id),
  });
  const groups = useMemo(() => buildIpasFileList(ipas, chatFiles ?? []), [ipas, chatFiles]);

  return (
    <div className="mb-4" data-testid="ipas-files-list">
      <h3 className="text-sm font-semibold text-foreground">Files</h3>
      {chatFailed && (
        <p role="alert" className="py-1 text-sm text-destructive">
          Could not load the Chat's files.
        </p>
      )}
      {groups.length === 0 ? (chatFailed ? null : (
        <p className="py-2 text-sm text-muted-foreground">No files on this IPAS.</p>
      )) : (
        groups.map((group) => (
          <section key={group.key} className="mt-2" aria-label={group.title} data-testid={`ipas-files-group-${group.key}`}>
            <h4 className="text-xs font-medium text-foreground">{group.title}</h4>
            <ul className="divide-y divide-border">
              {group.files.map((file) => (
                <FileRow key={file.key} file={file} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
