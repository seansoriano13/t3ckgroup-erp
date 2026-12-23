import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { commissionComputationService } from "../../../services/commissionComputationService";
import { commissionService } from "../../../services/commissionService";
import { useRecordParam } from "../../../hooks/useRecordParam";
import ConfirmDialog from "../../ui/ConfirmDialog";
import EmptyState from "../../ui/EmptyState";
import PageLoading from "../../ui/PageLoading";
import WarningLine from "../../ui/WarningLine";
import ComputationForm from "./ComputationForm";
import SavedComputations from "./SavedComputations";
import { blankDraft, draftOf } from "./computationDraft";
import { useCommissionSplits } from "./useCommissionDashboard";

/**
 * The Computation tab: work out one commission by hand, see every department's and person's share, save
 * it, and print it. `?computation=<id>` opens a saved one. Shown to the full view only; the database
 * refuses everyone else.
 */
export default function ComputationTab({ rates, ratesLoading }) {
  const { recordId, open, close } = useRecordParam("computation");
  const saved = useQuery({ queryKey: ["commissionComputations"], queryFn: () => commissionComputationService.list() });
  const departments = useQuery({ queryKey: ["commissionComputationDepartments"], queryFn: () => commissionComputationService.getDepartments() });
  const holders = useQuery({ queryKey: ["commissionHolders", "company"], queryFn: () => commissionService.getPositionHolders() });
  const { splits, isLoading: loadingSplits } = useCommissionSplits();

  // A new form each time: `copy` is what Duplicate starts it with.
  const [fresh, setFresh] = useState({ n: 0, copy: null });
  const dirty = useRef(false);
  const [asking, setAsking] = useState(null);
  const leave = (go) => {
    if (dirty.current) setAsking(() => go);
    else go();
  };

  const error = saved.error ?? departments.error;
  if (error) return <EmptyState icon={AlertCircle} title="Couldn't load the Commission Computations" description={error.message} />;
  if (saved.isLoading || departments.isLoading || holders.isLoading || loadingSplits || ratesLoading) return <PageLoading />;

  const record = saved.data.find((c) => c.id === recordId) ?? null;
  const start = record
    ? draftOf(record)
    : (fresh.copy ?? blankDraft({ departments: departments.data, holders: holders.data ?? [], splits, rates, projectType: "CP" }));
  const startNew = (copy = null) => {
    dirty.current = false;
    setFresh((f) => ({ n: f.n + 1, copy }));
    close();
  };

  return (
    <div className="space-y-8">
      {recordId && !record && !saved.isFetching && <WarningLine>That Commission Computation is no longer here. This is a new one.</WarningLine>}
      <ComputationForm
        key={record ? `${record.id}-${record.updatedAt}` : `new-${fresh.n}`}
        record={record}
        start={start}
        unsavedCopy={!record && !!fresh.copy}
        saved={saved.data}
        splits={splits}
        onDirty={(value) => {
          dirty.current = value;
        }}
        onSaved={(id) => {
          dirty.current = false;
          open(id, { replace: true });
        }}
        onNew={() => leave(() => startNew())}
        onDuplicate={(copy) => startNew(copy)}
        onDeleted={() => startNew()}
      />
      <SavedComputations saved={saved.data} openId={record?.id ?? null} onOpen={(id) => id !== record?.id && leave(() => open(id))} />
      <ConfirmDialog
        open={!!asking}
        onOpenChange={(next) => !next && setAsking(null)}
        title="Leave without saving?"
        description="What you typed on this computation will be lost."
        confirmLabel="Leave"
        cancelLabel="Stay"
        tone="destructive"
        onConfirm={() => {
          dirty.current = false;
          asking();
          setAsking(null);
        }}
      />
    </div>
  );
}
