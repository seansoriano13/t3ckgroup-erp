import { useState } from "react";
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
import { RELEASE_STATUS, releaseCoverage, releaseName } from "./commissionView";
import { Segmented } from "./parts";
import ReleaseLine from "./ReleaseLine";

const VIEWS = [
  { value: "in_release", label: "On this release" },
  { value: "held_back", label: "Held back" },
  { value: "paid_outside", label: "Paid outside the app" },
];

const sum = (lines, key) => lines.reduce((total, line) => total + (line[key] || 0), 0);

const rowFor = (line, canManage) => ({
  key: line.id,
  main: line.clientName,
  sub: [line.sorNo, line.projectTitle].filter(Boolean).join(" · "),
  quantity: line.status === "in_release" && !line.unrated ? formatPHP(line.releaseAmount) : undefined,
  badge: line.unrated
    ? { label: "No rate", theme: "amber" }
    : line.people?.some((p) => p.adjustment)
      ? { label: "Adjusted", theme: "amber" }
      : undefined,
  children: <ReleaseLine line={line} canManage={canManage} />,
});

function Lines({ release }) {
  const [view, setView] = useState("in_release");
  const lines = release.lines.filter((l) => l.status === view);
  const paging = usePaging(lines);
  const current = release.lines.filter((l) => l.status === "in_release");
  const canManage = release.canManage && release.status === "draft";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-lg font-semibold text-foreground">{releaseName(release)}</p>
          <p className="text-xs text-muted-foreground">{releaseCoverage(release)}</p>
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
      <Segmented
        label="Lines"
        options={VIEWS.map((v) => ({ value: v.value, label: `${v.label} (${release.lines.filter((l) => l.status === v.value).length})` }))}
        value={view}
        onChange={setView}
      />
      <LinerList label="Release lines" rows={paging.rows.map((line) => rowFor(line, canManage))} />
      {lines.length > 0 && <TablePager {...paging} noun="SORs" />}
    </div>
  );
}

/** One Commission Release and its lines, in the record window. */
export default function ReleaseWindow({ releaseId, onClose }) {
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
      {isLoading ? <PageLoading /> : error ? <RecordNotFound recordType="release" /> : data && <Lines key={data.id} release={data} />}
    </ModalShell>
  );
}
