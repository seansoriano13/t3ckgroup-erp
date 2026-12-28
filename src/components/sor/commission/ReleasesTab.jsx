import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { commissionService } from "../../../services/commissionService";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { usePaging } from "../../../hooks/usePaging";
import EmptyState from "../../ui/EmptyState";
import ModalShell from "../../ui/ModalShell";
import PageLoading from "../../ui/PageLoading";
import { TablePager } from "../../ui/TablePager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { formatContractDate, formatPercent, missingLabel, releaseName, waitingReasons } from "./commissionView";
import { Segmented } from "./parts";
import ReleaseConditions from "./ReleaseConditions";
import ReleaseList from "./ReleaseList";
import { WARRANTY_HELP, warrantyBadge } from "./warrantyView";

const sorTitle = (row) => [row.sorNo, row.projectTitle].filter(Boolean).join(" · ");

/** Ready means nothing holds it: no missing condition, and no wait for its cycle or a later release (#1899). */
const isReady = (row) => row.ready && !row.waiting?.length;

/** The part kept back for the warranty has a release of its own (#1912). */
function WarrantyPart({ hold }) {
  const { schedule, state, percent } = hold;
  const where = schedule?.release ? `${releaseName(schedule.release)}${state === "partly_returned" ? ", the rest waits for the client" : ""}` : warrantyBadge(hold).label.toLowerCase();
  return <p title={WARRANTY_HELP} className="text-xs text-muted-foreground">Warranty Hold {formatPercent(percent)}: {where}</p>;
}

/** The release an SOR is on or will join, and why it is not an earlier one. */
function NextRelease({ row }) {
  const says = row.paidOutside ? "Paid outside the app" : row.release ? releaseName(row.release) : "None yet";
  const how = row.paidOutside || !row.release ? undefined : row.onRelease ? "It is on this release." : "The release it joins if nothing changes.";
  return (
    <div className="min-w-0">
      <p className="text-foreground" title={how}>{says}</p>
      {waitingReasons(row).map((reason) => (
        <p key={reason} className="text-xs text-muted-foreground">{reason}</p>
      ))}
      {row.warrantyHold && <WarrantyPart hold={row.warrantyHold} />}
    </div>
  );
}

/**
 * The Releases tab: the Commission Releases (#1615), then (#1614) the SORs with a Contract Date that are not ready, what each is
 * missing, and which release it waits for (#1899). A row opens its Release Conditions (`?conditions=<sor id>`). An Operations Position
 * Holder with no wider view gets only the SORs waiting for their tick.
 */
export default function ReleasesTab() {
  const [ready, setReady] = useState(false);
  const { recordId, open, close } = useRecordParam("conditions");
  const { data, error, isLoading } = useQuery({
    queryKey: ["commissionReadiness"],
    queryFn: () => commissionService.getReleaseReadiness(),
  });
  const mine = data?.scope === "mine";
  const rows = (data?.rows ?? []).filter((r) => isReady(r) === (!mine && ready));
  const paging = usePaging(rows);
  const openRow = data?.rows.find((r) => r.opportunityId === recordId);
  const heading = mine ? "Waiting for your Project Completion tick" : ready ? "Ready" : "Not ready yet";

  if (isLoading) return <PageLoading />;
  if (error) return <EmptyState icon={AlertCircle} title="Couldn't load the SORs" description={error.message} />;

  return (
    <div className="space-y-8">
      <ReleaseList />
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">{heading}</h2>
          {!mine && (
            <Segmented
              label="Readiness"
              options={[
                { value: false, label: "Not ready yet" },
                { value: true, label: "Ready" },
              ]}
              value={ready}
              onChange={setReady}
            />
          )}
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={CheckCircle2} title={ready && !mine ? "No SOR is ready yet" : "Nothing is waiting"} />
        ) : (
          <>
            <Table stackOnPhone>
              <TableHeader>
                <TableRow>
                  <TableHead phone="title">SOR</TableHead>
                  <TableHead>Contract Date</TableHead>
                  <TableHead>Missing</TableHead>
                  {!mine && <TableHead>Release</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.rows.map((r) => (
                  <TableRow key={r.opportunityId} onClick={() => open(r.opportunityId)} className="cursor-pointer">
                    <TableCell>
                      <p className="font-medium text-foreground">{r.clientName}</p>
                      <p className="text-xs text-muted-foreground">{sorTitle(r)}</p>
                    </TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{formatContractDate(r.contractDate)}</TableCell>
                    <TableCell className="text-muted-foreground">{r.missing.map(missingLabel).join(", ") || "Nothing"}</TableCell>
                    {!mine && (
                      <TableCell>
                        <NextRelease row={r} />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <TablePager {...paging} noun="SORs" />
          </>
        )}

        <ModalShell
          open={!!recordId}
          onOpenChange={(next) => !next && close()}
          size="record"
          badge="C"
          title={openRow ? `Release Conditions, ${openRow.sorNo}` : "Release Conditions"}
          crumbs={["Releases", openRow?.sorNo ?? "SOR"]}
          bodyClassName="overflow-y-auto p-6"
        >
          {openRow && (
            <div className="mb-4">
              <p className="text-lg font-semibold text-foreground">{openRow.clientName}</p>
              <p className="text-xs text-muted-foreground">{sorTitle(openRow)}</p>
            </div>
          )}
          {recordId && <ReleaseConditions opportunityId={recordId} />}
        </ModalShell>
      </section>
    </div>
  );
}
