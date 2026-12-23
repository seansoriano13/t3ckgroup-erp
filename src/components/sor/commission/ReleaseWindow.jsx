import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { usePaging } from "../../../hooks/usePaging";
import { formatPHP } from "../../../constants/sor";
import { manilaDayOf } from "@/lib/manilaDate.js";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import NumbersStrip from "../../record/NumbersStrip";
import LinerList from "../../record/LinerList";
import StatusBadge from "../../StatusBadge";
import ModalShell from "../../ui/ModalShell";
import PageLoading from "../../ui/PageLoading";
import RecordNotFound from "../../ui/RecordNotFound";
import { TablePager } from "../../ui/TablePager";
import { RELEASE_STATUS, formatContractDate, releaseName } from "./commissionView";
import { Segmented } from "./parts";
import ReleaseDates from "./ReleaseDates";
import ReleaseLine from "./ReleaseLine";
import { refreshCommission } from "./refreshCommission";
import ReleaseConfirmations from "./ReleaseConfirmations";
import Releasing from "./Releasing";

const VIEWS = [
  { value: "in_release", label: "On this release" },
  { value: "held_back", label: "Held back" },
  { value: "paid_outside", label: "Paid outside the app" },
];

const sum = (lines, key) => lines.reduce((total, line) => total + (line[key] || 0), 0);

const badgeFor = (line) => {
  if (line.approved) return { label: "Approved", theme: "green" };
  if (line.unrated) return { label: "No rate", theme: "amber" };
  if (line.people?.some((p) => p.adjustment)) return { label: "Adjusted", theme: "amber" };
  return undefined;
};

const rowFor = (line, canManage, focusLineId) => ({
  key: line.id,
  defaultOpen: line.id === focusLineId,
  // Each open line reads its Approval.
  lazy: true,
  main: line.clientName,
  sub: [line.sorNo, line.projectTitle].filter(Boolean).join(" · "),
  quantity: line.status === "in_release" && !line.unrated ? formatPHP(line.releaseAmount) : undefined,
  badge: badgeFor(line),
  children: <ReleaseLine line={line} canManage={canManage} />,
});

/** Approving the whole release: only when no line is waiting. */
function Approval({ release }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const approve = useMutation({
    mutationFn: () => commissionService.approveRelease(release.id),
    onSuccess: () => toast.success("Release approved."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "release"),
  });

  if (release.status !== "draft") {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Approved by {release.approvedBy?.name} on {formatContractDate(manilaDayOf(release.approvedAt))}. Nothing on it changes.
        </p>
        <Releasing release={release} />
      </div>
    );
  }
  if (!release.canManage) return null;

  const says = release.waitingCount > 0
    ? `Lines waiting for approval: ${release.waitingCount}`
    : release.approvedCount > 0
      ? "No line is waiting."
      : "No line is approved: nobody gets an amount.";

  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <p className="text-xs text-muted-foreground">{says}</p>
      <Button type="button" size="sm" disabled={release.waitingCount > 0 || approve.isPending} onClick={() => setAsking(true)}>
        Approve release
      </Button>
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={setAsking}
          title={`Approve ${releaseName(release)}`}
          description={
            release.approvedCount
              ? "Its lines, adjustments and Release Conditions can no longer change. This cannot be undone."
              : "No line is approved, so nobody gets an amount. The release cannot be reopened."
          }
          confirmLabel="Approve release"
          tone="approve"
          onConfirm={() => approve.mutate()}
        />
      )}
    </div>
  );
}

function Lines({ release, focusLineId }) {
  const focus = release.lines.find((l) => l.id === focusLineId);
  const [view, setView] = useState(focus?.status ?? "in_release");
  // The line a link names comes first, so it is on the first page.
  const lines = release.lines.filter((l) => l.status === view).sort((a, b) => (b.id === focusLineId) - (a.id === focusLineId));
  const paging = usePaging(lines);
  const current = release.lines.filter((l) => l.status === "in_release");
  const canManage = release.canManage && release.status === "draft";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-lg font-semibold text-foreground">{releaseName(release)}</p>
          <ReleaseDates release={release} canManage={canManage} />
        </div>
        <StatusBadge {...RELEASE_STATUS[release.status]} />
      </div>
      <NumbersStrip
        stats={[
          { label: "To be released", value: formatPHP(sum(current, "releaseAmount")) },
          { label: "Kept by company", value: formatPHP(sum(current, "keptByCompany")) },
          { label: "Not assigned", value: formatPHP(sum(current, "unassignedAmount")) },
          { label: "SORs", value: current.length },
        ]}
      />
      <Approval release={release} />
      {release.status === "released" && <ReleaseConfirmations releaseId={release.id} />}
      <Segmented
        label="Lines"
        options={VIEWS.map((v) => ({ value: v.value, label: `${v.label} (${release.lines.filter((l) => l.status === v.value).length})` }))}
        value={view}
        onChange={setView}
      />
      <LinerList label="Release lines" rows={paging.rows.map((line) => rowFor(line, canManage, focusLineId))} />
      {lines.length > 0 && <TablePager {...paging} noun="SORs" />}
    </div>
  );
}

/** One Commission Release and its lines, in the record window. */
export default function ReleaseWindow({ releaseId, focusLineId, onClose }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["commissionRelease", releaseId],
    queryFn: () => commissionService.getRelease(releaseId),
    enabled: !!releaseId,
    retry: false,
  });
  const name = data ? releaseName(data) : "Release";

  return (
    <ModalShell
      open={!!releaseId}
      onOpenChange={(next) => !next && onClose()}
      size="record"
      badge="C"
      title={name}
      crumbs={["Releases", name]}
      bodyClassName="overflow-y-auto p-6"
    >
      {isLoading ? <PageLoading /> : error ? <RecordNotFound recordType="release" /> : data && <Lines key={`${data.id}${focusLineId ?? ""}`} release={data} focusLineId={focusLineId} />}
    </ModalShell>
  );
}
