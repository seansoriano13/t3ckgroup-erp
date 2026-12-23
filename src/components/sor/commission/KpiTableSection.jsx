import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Pencil } from "lucide-react";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import QueryError from "../../ui/QueryError";
import BandsEditor from "./BandsEditor";
import { formatContractDate } from "./commissionView";
import { KPI_TABLE } from "./kpiView";
import { Meter, UsageRow, UsageSection } from "./parts";
import { refreshCommission } from "./refreshCommission";

const DECIDED = "Both Commission Final Approvers agree on a percentage for each person";

function ChangeStart({ start, onClose }) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState(start);
  const change = useMutation({
    mutationFn: () => kpiScoreService.setCutStart(day),
    onSuccess: () => toast.success("The day cuts start is changed."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "kpiTable"),
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Change the day cuts start"
      description="A release has cuts when its Commission Cycle starts on or after this day. A Negligence Case lowers nothing when it happened before it. An Approved release never changes, so a day that would change one is refused."
      confirmLabel="Change day"
      confirmDisabled={!day || day === start}
      onConfirm={() => change.mutate()}
    >
      <Input type="date" aria-label="Day cuts start" value={day} onChange={(e) => setDay(e.target.value)} />
    </ConfirmDialog>
  );
}

/** The policy's KPI table and the day cuts start (#1908). Everyone reads them, a Super Admin sets them. */
export default function KpiTableSection({ canEdit }) {
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const { data: bands, error, refetch } = useQuery({ queryKey: ["commissionKpiBands"], queryFn: () => kpiScoreService.getBands() });
  const { data: start } = useQuery({ queryKey: ["commissionCutStart"], queryFn: () => kpiScoreService.getCutStart() });

  return (
    <UsageSection
      title="KPI table"
      description="How much of each share a KPI Score pays. The company keeps the rest."
      action={canEdit && bands && !editing && (
        <Button type="button" variant="outline" size="sm" aria-label="Edit the KPI table" onClick={() => setEditing(true)}>
          <Pencil /> Edit
        </Button>
      )}
    >
      {editing ? (
        <BandsEditor table={KPI_TABLE} title="KPI table" bands={bands} save={kpiScoreService.setBands} change="kpiTable" saved="The KPI table is updated." onDone={() => setEditing(false)} />
      ) : error ? (
        <QueryError title="Couldn't load the KPI table" onRetry={refetch} className="m-3" />
      ) : bands?.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          The KPI table is not typed yet. A release that needs it can&apos;t be approved. {canEdit ? "Type it with Edit." : "A Super Admin types it here."}
        </p>
      ) : (
        (bands ?? []).map((b) => (
          <UsageRow
            key={b.from}
            label={`${b.from} to ${b.to}`}
            sub={b.keep == null ? DECIDED : undefined}
            meter={b.keep == null ? null : <Meter value={b.keep} />}
            value={b.keep == null ? "Per person" : `${b.keep}%`}
          />
        ))
      )}
      {start && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Cuts start on {formatContractDate(start)}</p>
            <p className="text-xs text-muted-foreground">KPI cuts and Negligence Cases count on a release whose Commission Cycle starts on or after this day. A case that happened before it cuts nothing.</p>
          </div>
          {canEdit && <Button type="button" variant="outline" size="sm" onClick={() => setMoving(true)}>Change day</Button>}
        </div>
      )}
      {moving && <ChangeStart start={start} onClose={() => setMoving(false)} />}
    </UsageSection>
  );
}
