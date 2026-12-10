import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { FileText, Megaphone, PenLine } from "lucide-react";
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

/** One Memo opened over the list: number, subject, text, PDF, who posted it and when. */
export default function MemoSheet({ memo, index, total, onStep, onClose }) {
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
          {m.signedAt && <SignedBlock memo={m} />}
          {canSeeList && <SigningList memo={m} />}
        </SlideOverBody>
        {m.toSign && <SignFooter memo={m} />}
        </>
      )}
    </SlideOver>
  );
}
