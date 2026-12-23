import { useQuery } from "@tanstack/react-query";
import { commissionService } from "../../../services/commissionService";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { usePaging } from "../../../hooks/usePaging";
import ModalShell from "../../ui/ModalShell";
import RecordNotFound from "../../ui/RecordNotFound";
import { TablePager } from "../../ui/TablePager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { formatContractDate, releaseCycle, releaseName } from "./commissionView";
import ReleaseConfirmations from "./ReleaseConfirmations";

/**
 * The Released releases for HR, who follow up on Received Confirmations without seeing amounts
 * (#1617). The database gives anyone else an empty list, and nothing shows.
 */
export default function FollowUpReleases() {
  const { recordId, open, close } = useRecordParam("release");
  const { data } = useQuery({
    queryKey: ["commissionFollowUp"],
    queryFn: () => commissionService.getFollowUpReleases(),
  });
  const releases = data ?? [];
  const paging = usePaging(releases);
  const opened = releases.find((r) => r.id === recordId);
  const name = opened ? releaseName(opened) : "Release";

  if (!data || (releases.length === 0 && !recordId)) return null;

  return (
    <section aria-label="Releases" className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">Releases</h2>
      <Table stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead phone="title">Release</TableHead>
            <TableHead>Cycle</TableHead>
            <TableHead>Cut-off</TableHead>
            <TableHead>Released on</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {paging.rows.map((r) => (
            <TableRow key={r.id} onClick={() => open(r.id)} className="cursor-pointer">
              <TableCell className="font-medium text-foreground">{releaseName(r)}</TableCell>
              <TableCell className="text-muted-foreground">{releaseCycle(r)}</TableCell>
              <TableCell className="tabular-nums text-muted-foreground">{formatContractDate(r.collectionCutoff)}</TableCell>
              <TableCell className="tabular-nums text-muted-foreground">{formatContractDate(r.releasedOn)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <TablePager {...paging} noun="releases" />
      <ModalShell
        open={!!recordId}
        onOpenChange={(next) => !next && close()}
        size="record"
        badge="C"
        title={name}
        crumbs={["Releases", name]}
        bodyClassName="overflow-y-auto p-6"
      >
        {opened ? <ReleaseConfirmations releaseId={opened.id} /> : <RecordNotFound recordType="release" />}
      </ModalShell>
    </section>
  );
}
