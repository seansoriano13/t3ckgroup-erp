import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { usePaging } from "../../../hooks/usePaging";
import { manilaDate } from "@/lib/manilaDate.js";
import { RELEASE_PARAMS } from "@/utils/recordTrail";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { TablePager } from "../../ui/TablePager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { CUTOFF_HELP, CYCLE_HELP, RELEASE_STATUS, formatContractDate, releaseCycle, releaseName } from "./commissionView";
import FollowUpReleases from "./FollowUpReleases";
import { Segmented } from "./parts";
import NotRegularList from "./NotRegularList";
import ReleaseWindow from "./ReleaseWindow";
import { refreshCommission } from "./refreshCommission";

const KINDS = [
  { value: "may", label: "May" },
  { value: "november", label: "November" },
  { value: "catch_up", label: "2026 catch-up" },
];

const joins = (kind) =>
  kind === "catch_up"
    ? "Every ready SOR collected by December 31, 2026 joins the draft, whatever its Contract Date."
    : "Every ready SOR with a Contract Date in its cycle or earlier, collected by its cut-off, joins the draft. You can move the cut-off afterwards.";

function NewRelease({ releases, open, onOpenChange, onMade }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState("may");
  const [year, setYear] = useState(manilaDate(new Date()).slice(0, 4));
  const kinds = KINDS.filter((k) => k.value !== "catch_up" || !releases.some((r) => r.kind === "catch_up"));

  const make = useMutation({
    mutationFn: () => commissionService.createRelease(kind, kind === "catch_up" ? null : Number(year)),
    onSuccess: onMade,
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "release"),
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="New release"
      description={joins(kind)}
      confirmLabel="Make draft"
      confirmDisabled={kind !== "catch_up" && !/^\d{4}$/.test(year)}
      onConfirm={() => make.mutate()}
    >
      <div className="space-y-3">
        <Segmented label="Kind" options={kinds} value={kind} onChange={setKind} />
        {kind !== "catch_up" && (
          <Input type="number" aria-label="Year" value={year} onChange={(e) => setYear(e.target.value)} containerClassName="w-32" />
        )}
      </div>
    </ConfirmDialog>
  );
}

/**
 * The Commission Releases (#1615), above the readiness list. A row opens its window (`?release=<id>`);
 * `?line=<id>` (the Approval Center, a notice) opens the release at that line.
 * The database serves them to the full view only; everyone else sees nothing here.
 */
export default function ReleaseList() {
  const { recordId, open } = useRecordParam("release");
  const [params, setParams] = useSearchParams();
  const lineId = params.get("line");
  const lineRelease = useQuery({
    queryKey: ["commissionLineRelease", lineId],
    queryFn: () => commissionService.getLineRelease(lineId),
    enabled: !!lineId && !recordId,
    retry: false,
  });
  const close = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        RELEASE_PARAMS.forEach((name) => next.delete(name));
        return next;
      },
      { replace: true },
    );
  const [making, setMaking] = useState(false);
  const { data, error } = useQuery({
    queryKey: ["commissionReleases"],
    queryFn: () => commissionService.getReleases(),
  });
  const releases = data?.releases ?? [];
  const paging = usePaging(releases);
  const drafting = releases.some((r) => r.status === "draft");

  if (error) return <p className="text-sm text-muted-foreground">Couldn&apos;t load the releases.</p>;
  if (!data) return null;
  if (!data.canSee)
    return (
      <>
        <NotRegularList />
        <FollowUpReleases />
      </>
    );

  return (
    <section aria-label="Releases" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Releases</h2>
        {data.canManage && (
          <Button type="button" size="sm" disabled={drafting} title={drafting ? "Another release is still a Draft" : undefined} onClick={() => setMaking(true)}>
            New release
          </Button>
        )}
      </div>

      {releases.length === 0 ? (
        <p className="text-sm text-muted-foreground">No release yet.</p>
      ) : (
        <>
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">Release</TableHead>
                <TableHead title={CYCLE_HELP}>Cycle</TableHead>
                <TableHead title={CUTOFF_HELP}>Cut-off</TableHead>
                <TableHead>SORs</TableHead>
                <TableHead>State</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((r) => (
                <TableRow key={r.id} onClick={() => open(r.id)} className="cursor-pointer">
                  <TableCell className="font-medium text-foreground">{releaseName(r)}</TableCell>
                  <TableCell className="text-muted-foreground">{releaseCycle(r)}</TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">{formatContractDate(r.collectionCutoff)}</TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">{r.lineCount}</TableCell>
                  <TableCell>
                    <StatusBadge {...RELEASE_STATUS[r.status]} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="releases" />
        </>
      )}

      {making && <NewRelease releases={releases} open onOpenChange={setMaking} onMade={open} />}
      <ReleaseWindow releaseId={recordId ?? (lineId ? lineRelease.data : null)} focusLineId={lineId} onClose={close} />
    </section>
  );
}
