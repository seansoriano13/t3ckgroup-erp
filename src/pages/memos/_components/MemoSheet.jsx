import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { FileText, Megaphone, PenLine, Pencil, Users } from "lucide-react";
import SlideOver, { SlideOverBody, SlideOverFooter } from "@/components/ui/SlideOver";
import { Button } from "@/components/ui/button";
import { Image } from "@/components/ui/image";
import SignatureCaptureModal from "@/components/profile/SignatureCaptureModal";
import { useAuth } from "@/context/AuthContext";
import { signatureService } from "@/services/signatureService";
import StatusBadge from "@/components/StatusBadge";
import { ExternalLink } from "@/components/ui/external-link";
import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import SigningList from "./SigningList";
import { getPermissionContext } from "@/utils/permissions";
import { formatWhen } from "./memoFormat";
import { audienceLabel, memoService } from "@/services/memoService";
import EditMemoDialog from "./EditMemoDialog";
import AudienceDialog from "./AudienceDialog";

export function MemoMark({ memo }) {
  if (memo.toSign) return <StatusBadge theme="amber" label="To sign" />;
  if (memo.signedAt) return <StatusBadge theme="green" label="Signed" />;
  return null;
}

/** The signer's own signature and the time, on a Memo they signed. */
function SignedBlock({ memo }) {
  const { data: url } = useQuery({
    queryKey: ["signatureUrl", memo.signaturePath],
    queryFn: () => signatureService.getSignatureUrl(memo.signaturePath),
    enabled: !!memo.signaturePath,
  });
  return (
    <DetailSection title="Signed">
      <p className="text-sm font-semibold text-foreground">Signed {formatWhen(memo.signedAt)}</p>
      {url && (
        <div className="mt-3 inline-block rounded-lg border border-border bg-card p-3">
          <Image src={url} alt="Your signature" className="max-h-20 max-w-full object-contain" />
        </div>
      )}
    </DetailSection>
  );
}

/** Sign with the saved signature; with none saved, the signature window opens first and signing follows the save. */
function SignFooter({ memo }) {
  const { user, updateUserPreferences } = useAuth();
  const queryClient = useQueryClient();
  const [capturing, setCapturing] = useState(false);
  const signing = useMutation({
    mutationFn: () => memoService.sign(memo.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["memos"] });
      toast.success("Memo signed.");
    },
    onError: (e) => toast.error(e.message || "The Memo could not be signed."),
  });
  return (
    <SlideOverFooter>
      <Button
        variant="primary"
        className="w-full"
        disabled={signing.isPending}
        onClick={() => (user?.signaturePath ? signing.mutate() : setCapturing(true))}
      >
        <PenLine size={14} /> Sign
      </Button>
      <SignatureCaptureModal
        isOpen={capturing}
        onClose={() => setCapturing(false)}
        employeeId={user?.id}
        onSuccess={(updated) => {
          updateUserPreferences?.({ signaturePath: updated.signature_path });
          setCapturing(false);
          signing.mutate();
        }}
      />
    </SlideOverFooter>
  );
}

/** HR and Super Admin: edit the Memo, change who it is for, and read the record of Small fixes. */
function ManageBlock({ memo }) {
  const [editing, setEditing] = useState(false);
  const [audience, setAudience] = useState(false);
  const { data: edits = [] } = useQuery({
    queryKey: ["memoEdits", memo.id],
    queryFn: () => memoService.edits(memo.id),
    enabled: !!memo.edited_at,
  });
  return (
    <DetailSection title="Manage">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
          <Pencil size={14} /> Edit
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAudience(true)}>
          <Users size={14} /> Who it is for
        </Button>
      </div>
      {edits.length > 0 && (
        <ul className="mt-3 space-y-2 text-xs text-muted-foreground">
          {edits.map((e) => (
            <li key={e.id} className="rounded-lg border border-border bg-muted/30 p-2.5">
              <span className="font-semibold text-foreground">Small fix</span> by {e.editor?.name ?? "HR"} · {formatWhen(e.edited_at)}
              <span className="mt-1 block break-words">Before: {e.old_subject}</span>
              <span className="block whitespace-pre-wrap break-words">{e.old_body}</span>
            </li>
          ))}
        </ul>
      )}
      <EditMemoDialog memo={memo} open={editing} onOpenChange={setEditing} />
      <AudienceDialog memo={memo} open={audience} onOpenChange={setAudience} />
    </DetailSection>
  );
}

/** The Memo PDF, opened through a short-lived signed link from the private bucket. */
function MemoPdfLink({ version }) {
  const { data: href } = useQuery({
    queryKey: ["memoPdfLink", version.pdf_path],
    queryFn: () => memoService.pdfLink(version.pdf_path),
    staleTime: 5 * 60 * 1000,
  });
  return (
    <div className="mt-4">
      <ExternalLink
        href={href || undefined}
        className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-muted"
      >
        <FileText size={16} className="text-muted-foreground" />
        {version.pdf_name || "Memo PDF"}
      </ExternalLink>
    </div>
  );
}

/** One Memo opened over the list: number, subject, text, PDF, who posted it and when. */
export default function MemoSheet({ memo, index, total, onStep, onClose, canEdit = false }) {
  const { user } = useAuth();
  const { isHr, isSuperAdmin } = getPermissionContext(user);
  const canSeeList = !!(isHr || isSuperAdmin);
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
        <>
        <SlideOverBody>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{m.version?.body}</p>
          {m.version?.pdf_path && <MemoPdfLink version={m.version} />}
          <DetailSection title="Details"><dl>
            <DetailRow label="Posted by">{m.poster?.name ?? "—"}</DetailRow>
            <DetailRow label="Posted">{formatWhen(m.posted_at)}</DetailRow>
            <DetailRow label="For">{audienceLabel(m)}</DetailRow>
            <DetailRow label="Version">{String(m.current_version)}</DetailRow>
            {m.edited_at && <DetailRow label="Edited">{formatWhen(m.edited_at)}</DetailRow>}
          </dl></DetailSection>
          {m.toSign && m.signedVersion != null && m.signedVersion < m.current_version && (
            <p className="mt-4 rounded-lg border border-amber-6 bg-amber-3 px-3 py-2 text-sm text-foreground">
              You signed Version {m.signedVersion}. Version {m.current_version} needs your signature.
            </p>
          )}
          {m.signedAt && <SignedBlock memo={m} />}
          {canEdit && <ManageBlock memo={m} />}
          {canSeeList && <SigningList memo={m} />}
        </SlideOverBody>
        {m.toSign && <SignFooter memo={m} />}
        </>
      )}
    </SlideOver>
  );
}
