import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMutation } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { BellRing, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Image } from "@/components/ui/image";
import { DetailSection } from "@/components/ui/DetailParts";
import StatusBadge from "@/components/StatusBadge";
import { signatureService } from "@/services/signatureService";
import { memoService } from "@/services/memoService";
import { formatWhen } from "./memoFormat";
import { downloadSigningCsv, signingCounts } from "./memoExport";

/** A small signature picture, fetched with the HR / Super Admin read rule. */
function SignatureThumb({ path, name }) {
  const { data: url } = useQuery({
    queryKey: ["signatureUrl", path],
    queryFn: () => signatureService.getSignatureUrl(path),
    enabled: !!path,
  });
  if (!url) return <span className="h-8 w-16 shrink-0" />;
  return <Image src={url} alt={`Signature of ${name}`} className="h-8 w-16 shrink-0 object-contain" />;
}

/** HR and Super Admin: who was asked to sign the current Version, who did, Remind all and Export. */
export default function SigningList({ memo }) {
  const queryClient = useQueryClient();
  const versionId = memo.version?.id;
  const { data: rows = [], isLoading, isError } = useQuery({
    queryKey: ["memoSigning", memo.id, versionId],
    queryFn: () => memoService.signingList(versionId),
    enabled: !!versionId,
  });
  const counts = signingCounts(rows);

  const remind = useMutation({
    mutationFn: () => memoService.remindUnsigned(memo.id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["memos"] });
      toast.success(res?.sent === 1 ? "Reminder sent to 1 person." : `Reminder sent to ${res?.sent ?? 0} people.`);
    },
    onError: (e) => toast.error(e.message || "The reminder could not be sent."),
  });

  return (
    <DetailSection title="Signing list">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-foreground" aria-live="polite">
          <span className="font-semibold">{counts.signed} signed</span>
          <span className="text-muted-foreground"> · {counts.notSigned} not signed · {counts.total} asked</span>
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={counts.notSigned === 0 || remind.isPending} onClick={() => remind.mutate()}>
            <BellRing size={14} /> Remind all
          </Button>
          <Button variant="outline" size="sm" disabled={rows.length === 0} onClick={() => downloadSigningCsv(memo, rows)}>
            <Download size={14} /> Export
          </Button>
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {memo.last_reminded_at
          ? `Last reminded ${formatWhen(memo.last_reminded_at)}${memo.reminder?.name ? ` by ${memo.reminder.name}` : ""}`
          : "Nobody has been reminded yet."}
      </p>

      {isLoading && <p className="mt-3 text-sm text-muted-foreground">Loading the list…</p>}
      {isError && <p className="mt-3 text-sm text-red-11">The signing list could not be loaded.</p>}
      {!isLoading && !isError && rows.length === 0 && <p className="mt-3 text-sm text-muted-foreground">Nobody was asked to sign this Version.</p>}
      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-card">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">{r.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {r.department || "No department"}
                  {r.signedAt ? ` · ${formatWhen(r.signedAt)}` : ""}
                </p>
              </div>
              {r.signedAt && r.signaturePath && <SignatureThumb path={r.signaturePath} name={r.name} />}
              <StatusBadge theme={r.signedAt ? "green" : "amber"} label={r.signedAt ? "Signed" : "Not signed"} />
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}
