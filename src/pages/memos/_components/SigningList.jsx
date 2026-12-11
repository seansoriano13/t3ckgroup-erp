import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { BellRing, Download } from "lucide-react";
import QueryError from "@/components/ui/QueryError";
import StatusBadge from "@/components/StatusBadge";
import TabGroup from "@/components/ui/TabGroup";
import { Button } from "@/components/ui/button";
import { Image } from "@/components/ui/image";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { memoService } from "@/services/memoService";
import { signatureService } from "@/services/signatureService";
import { downloadSigningCsv, signingCounts } from "./memoExport";
import { formatWhen } from "./memoFormat";

const HEAD = "text-label font-bold uppercase tracking-wider";

/** A small signature picture. Only HR and Super Admin are sent its path. */
function SignatureThumb({ path, name }) {
  const { data: url } = useQuery({
    queryKey: ["signatureUrl", path],
    queryFn: () => signatureService.getSignatureUrl(path),
    enabled: !!path,
  });
  if (!url) return null;
  return <Image src={url} alt={`Signature of ${name}`} className="h-7 w-20 rounded bg-white object-contain" />;
}

/**
 * Everyone asked to sign the current Version, the ones who have not first. Anyone who can open the Memo sees
 * it; `canManage` (HR and Super Admin) adds the signatures, Remind all and Export.
 */
export default function SigningList({ memo, canManage = false }) {
  const queryClient = useQueryClient();
  const [show, setShow] = useState("all");
  const { data: rows = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["memoSigning", memo.id, memo.version?.id],
    queryFn: () => memoService.signingList(memo.id),
    enabled: !!memo.version?.id,
  });
  const counts = signingCounts(rows);
  const shown = rows.filter((r) => show === "all" || (show === "signed") === !!r.signedAt);

  const remind = useMutation({
    mutationFn: () => memoService.remindUnsigned(memo.id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["memos"] });
      toast.success(res?.sent === 1 ? "Reminder sent to 1 person." : `Reminder sent to ${res?.sent ?? 0} people.`);
    },
    onError: (e) => toast.error(e.message || "The reminder could not be sent."),
  });

  return (
    <section aria-label="Signatures">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-foreground">Signatures</h3>
          {counts.total > 0 && (
            <p className="mt-0.5 text-sm text-muted-foreground tabular-nums" aria-live="polite">
              {counts.signed} of {counts.total} signed
            </p>
          )}
        </div>
        {canManage && (
          <div className="flex flex-col items-end gap-1.5 max-sm:w-full max-sm:items-start">
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={counts.notSigned === 0 || remind.isPending} onClick={() => remind.mutate()}>
                <BellRing size={14} /> Remind all
              </Button>
              <Button variant="outline" size="sm" disabled={rows.length === 0} onClick={() => downloadSigningCsv(memo, rows)}>
                <Download size={14} /> Export
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {memo.last_reminded_at
                ? `Last reminded ${formatWhen(memo.last_reminded_at)}${memo.reminder?.name ? ` by ${memo.reminder.name}` : ""}`
                : "Nobody has been reminded yet."}
            </p>
          </div>
        )}
      </div>

      {isLoading && <div className="mt-4 h-40 animate-pulse rounded-xl bg-muted" role="status" aria-label="Loading the signatures" />}
      {isError && <QueryError title="The signatures could not be loaded." onRetry={refetch} />}
      {!isLoading && !isError && rows.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">Nobody was asked to sign this Memo.</p>
      )}
      {rows.length > 0 && (
        <>
          <TabGroup
            label="Show"
            className="mt-4 w-fit max-w-full"
            activeTab={show}
            onChange={setShow}
            tabs={[
              { value: "all", label: `Everyone (${counts.total})` },
              { value: "not", label: `Not yet (${counts.notSigned})` },
              { value: "signed", label: `Signed (${counts.signed})` },
            ]}
          />
          <div className="mt-3 overflow-hidden rounded-xl border border-border">
            {shown.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {show === "signed" ? "Nobody has signed yet." : "Everyone has signed."}
              </p>
            ) : (
              <Table stackOnPhone>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className={HEAD}>Employee</TableHead>
                    <TableHead className={HEAD}>Department</TableHead>
                    <TableHead className={HEAD}>Signed on</TableHead>
                    {canManage && <TableHead className={HEAD}>Signature</TableHead>}
                    <TableHead className={`${HEAD} text-right`}>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell phone="title" className="font-semibold text-foreground">{r.name}</TableCell>
                      <TableCell label="Department" className="text-xs text-muted-foreground">{r.department || "—"}</TableCell>
                      <TableCell label="Signed on" className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                        {r.signedAt ? formatWhen(r.signedAt) : "—"}
                      </TableCell>
                      {canManage && (
                        <TableCell label="Signature" phone={r.signaturePath ? undefined : "hide"}>
                          {r.signaturePath && <SignatureThumb path={r.signaturePath} name={r.name} />}
                        </TableCell>
                      )}
                      <TableCell phone="badge" className="text-right">
                        <StatusBadge theme={r.signedAt ? "green" : "amber"} label={r.signedAt ? "Signed" : "Not yet"} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </>
      )}
    </section>
  );
}
