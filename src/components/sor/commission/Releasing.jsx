import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Paperclip } from "lucide-react";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { storageService } from "@/services/storageService";
import { ALLOWED_EXTENSIONS_STRING, isAllowedAttachment, isOverLimit, sizeLimitMessage } from "@/utils/attachments";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { ExternalLink } from "../../ui/external-link";
import { FileInput } from "../../ui/FileInput";
import { Input } from "../../ui/input";
import { formatContractDate, releaseName } from "./commissionView";

const WHO = "Finance access or a Super Admin marks it Released. Released is final.";

/** The dialog that marks a release Released: reference number, date, and a proof file if wanted. */
function MarkReleased({ release, onClose }) {
  const queryClient = useQueryClient();
  const [reference, setReference] = useState("");
  const [releasedOn, setReleasedOn] = useState("");
  const [proof, setProof] = useState(null);
  const [uploading, setUploading] = useState(false);

  const mark = useMutation({
    mutationFn: () => commissionService.markReleased(release.id, { reference: reference.trim(), releasedOn, proofUrl: proof?.url ?? null }),
    onSuccess: () => toast.success("Marked Released."),
    onError: (err) => toast.error(err.message),
    onSettled: () => {
      for (const key of ["commissionRelease", "commissionReleases", "commissionFollowUp"]) queryClient.invalidateQueries({ queryKey: [key] });
    },
  });

  const attach = async ([file]) => {
    if (!isAllowedAttachment(file)) return toast.error(`${file.name} is not a supported file type.`);
    if (isOverLimit(file)) return toast.error(`${file.name}: ${sizeLimitMessage(file)}.`);
    setUploading(true);
    try {
      const { url } = await storageService.uploadFileToCloudinary(file);
      setProof({ url, name: file.name });
    } catch (error) {
      toast.error(error?.message || "The proof file couldn't be uploaded.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Mark ${releaseName(release)} released`}
      description="Each person with an amount is told and asked to confirm. This cannot be undone."
      confirmLabel="Mark released"
      confirmDisabled={!reference.trim() || !releasedOn || uploading || mark.isPending}
      onConfirm={() => mark.mutate()}
    >
      <div className="space-y-3">
        <Input aria-label="Reference number" placeholder="Voucher, payroll batch or check number" value={reference} onChange={(e) => setReference(e.target.value)} />
        <Input type="date" aria-label="Date released" value={releasedOn} onChange={(e) => setReleasedOn(e.target.value)} />
        <div className="flex flex-wrap items-center gap-2">
          <FileInput accept={ALLOWED_EXTENSIONS_STRING} disabled={uploading} onFiles={attach} size="sm" className="gap-1.5">
            <Paperclip size={13} aria-hidden="true" />
            {uploading ? "Uploading…" : "Attach proof (optional)"}
          </FileInput>
          {proof && <span className="truncate text-xs text-muted-foreground">{proof.name}</span>}
        </div>
      </div>
    </ConfirmDialog>
  );
}

/** How an Approved release was released, or the button that does it (#1617). */
export default function Releasing({ release }) {
  const [marking, setMarking] = useState(false);

  if (release.status === "released") {
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-foreground">
        <span>
          Released on {formatContractDate(release.releasedOn)} by {release.releasedBy?.name}. Reference: {release.referenceNo}
        </span>
        {release.proofUrl && (
          <ExternalLink href={release.proofUrl} className="inline-flex items-center gap-1.5 text-[13px] font-medium underline underline-offset-2">
            <Paperclip size={13} aria-hidden="true" />
            Proof file
          </ExternalLink>
        )}
      </p>
    );
  }
  if (!release.canRelease) return <p className="text-xs text-muted-foreground" title={WHO}>Waiting for Finance to mark it Released.</p>;

  return (
    <div className="flex justify-end">
      <Button type="button" size="sm" title={WHO} onClick={() => setMarking(true)}>
        Mark released
      </Button>
      {marking && <MarkReleased release={release} onClose={() => setMarking(false)} />}
    </div>
  );
}
