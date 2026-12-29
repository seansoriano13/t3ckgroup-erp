import { useQuery } from "@tanstack/react-query";
import { commissionService } from "../../../services/commissionService";
import { usePaging } from "../../../hooks/usePaging";
import { formatPHP } from "../../../constants/sor";
import NumbersStrip from "../../record/NumbersStrip";
import LinerList from "../../record/LinerList";
import StatusBadge from "../../StatusBadge";
import ModalShell from "../../ui/ModalShell";
import PageLoading from "../../ui/PageLoading";
import RecordNotFound from "../../ui/RecordNotFound";
import { TablePager } from "../../ui/TablePager";
import FinalApproval from "./FinalApproval";
import NegligenceCharges from "./negligence/NegligenceCharges";
import NotRegularList from "./NotRegularList";
import OpenBeforeApproval from "./OpenBeforeApproval";
import { RELEASE_STATUS, releaseName, roundingNote } from "./commissionView";
import { Segmented } from "./parts";
import ReleaseDates from "./ReleaseDates";
import ReleaseLine from "./ReleaseLine";
import ReleaseConfirmations from "./ReleaseConfirmations";
import { partName } from "./warrantyView";
import { useSearchParams } from "react-router";

const VIEWS = [
  { value: "in_release", label: "On this release" },
  { value: "held_back", label: "Held back" },
  { value: "paid_outside", label: "Paid outside the app" },
];

const badgeFor = (line) => {
  if (line.approved) return { label: "Approved", theme: "green" };
  if (line.unrated) return { label: "No rate", theme: "amber" };
  if (line.people?.some((p) => p.adjustment)) return { label: "Adjusted", theme: "amber" };
  return undefined;
};

const rowFor = (line, { canManage, isDraft, focusLineId }) => ({
  key: line.id,
  defaultOpen: line.id === focusLineId,
  // Each open line reads its Approval.
  lazy: true,
  main: line.clientName,
  sub: [line.sorNo, partName(line), line.projectTitle].filter(Boolean).join(" · "),
  quantity: line.status === "in_release" && !line.unrated ? formatPHP(line.releaseAmount) : undefined,
  badge: badgeFor(line),
  children: <ReleaseLine line={line} canManage={canManage} isDraft={isDraft} />,
});

function Lines({ release, focusLineId }) {
  const focus = release.lines.find((l) => l.id === focusLineId);
  // The chosen group of lines rides in the address, so Back from a SOR returns to it (ADR 0068).
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find((v) => v.value === params.get("lines"))?.value ?? focus?.status ?? "in_release";
  const setView = (next) =>
    setParams(
      (prev) => {
        const nextParams = new URLSearchParams(prev);
        nextParams.set("lines", next);
        return nextParams;
      },
      { replace: true },
    );
  // The line a link names comes first, so it is on the first page.
  const lines = release.lines.filter((l) => l.status === view).sort((a, b) => (b.id === focusLineId) - (a.id === focusLineId));
  const paging = usePaging(lines);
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
          { label: "To be released", value: formatPHP(release.totals.released), help: roundingNote(release.totals.rounding, "pools") },
          { label: "Kept by company", value: formatPHP(release.totals.keptByCompany) },
          { label: "Not assigned", value: formatPHP(release.totals.notAssigned) },
          { label: "SORs", value: release.lineCount },
        ]}
      />
      {release.status === "draft" && <NotRegularList release={release} />}
      <NegligenceCharges release={release} />
      <OpenBeforeApproval release={release} />
      <FinalApproval release={release} />
      {release.status === "released" && <ReleaseConfirmations releaseId={release.id} />}
      <Segmented
        label="Lines"
        options={VIEWS.map((v) => ({ value: v.value, label: `${v.label} (${release.lines.filter((l) => l.status === v.value).length})` }))}
        value={view}
        onChange={setView}
      />
      <LinerList label="Release lines" rows={paging.rows.map((line) => rowFor(line, { canManage, isDraft: release.status === "draft", focusLineId }))} />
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
