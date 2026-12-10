import { FileText, Megaphone } from "lucide-react";
import SlideOver, { SlideOverBody } from "@/components/ui/SlideOver";
import StatusBadge from "@/components/StatusBadge";
import { ExternalLink } from "@/components/ui/external-link";
import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { formatWhen } from "./memoFormat";
import { audienceLabel } from "@/services/memoService";

export function MemoMark({ memo }) {
  if (memo.toSign) return <StatusBadge theme="amber" label="To sign" />;
  return null;
}

/** One Memo opened over the list: number, subject, text, PDF, who posted it and when. */
export default function MemoSheet({ memo, index, total, onStep, onClose }) {
  return (
    <SlideOver
      record={memo}
      icon={Megaphone}
      crumb="Memos"
      identity={(m) => ({
        ref: m.number,
        title: m.version?.subject ?? "",
        badge: <MemoMark memo={m} />,
        subtitle: `Posted by ${m.poster?.name ?? "HR"} · ${formatWhen(m.posted_at)}`,
      })}
      index={index}
      total={total}
      onStep={onStep}
      onClose={onClose}
    >
      {(m) => (
        <SlideOverBody>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{m.version?.body}</p>
          {m.version?.pdf_url && (
            <div className="mt-4">
              <ExternalLink
                href={m.version.pdf_url}
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-muted"
              >
                <FileText size={16} className="text-muted-foreground" />
                {m.version.pdf_name || "Memo PDF"}
              </ExternalLink>
            </div>
          )}
          <DetailSection title="Details"><dl>
            <DetailRow label="Posted by">{m.poster?.name ?? "—"}</DetailRow>
            <DetailRow label="Posted">{formatWhen(m.posted_at)}</DetailRow>
            <DetailRow label="For">{audienceLabel(m)}</DetailRow>
            <DetailRow label="Version">{String(m.current_version)}</DetailRow>
          </dl></DetailSection>
        </SlideOverBody>
      )}
    </SlideOver>
  );
}
