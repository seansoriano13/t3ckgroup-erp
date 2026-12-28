import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Pencil } from "lucide-react";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { isPercentInRange } from "../../../utils/commission";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import QueryError from "../../ui/QueryError";
import { GRADES } from "./kpiView";
import { Meter, UsageRow, UsageSection } from "./parts";
import { refreshCommission } from "./refreshCommission";

const labelOf = (grade) => `Grade ${grade}`;

/** The five values as inputs. All of them are saved together. */
function EditForm({ saved, onDone }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => Object.fromEntries(GRADES.map((grade) => [grade, saved[grade] ?? ""])));
  const ready = GRADES.every((grade) => draft[grade] !== "" && isPercentInRange(draft[grade]));
  const save = useMutation({
    mutationFn: () => kpiScoreService.setGradePoints(GRADES.map((grade) => ({ grade, points: Number(draft[grade]) }))),
    onSuccess: () => {
      refreshCommission(queryClient, "gradePoints");
      toast.success("What each grade is worth is updated.");
      onDone();
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <form
      className="space-y-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
        {GRADES.map((grade) => (
          <div key={grade} className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{labelOf(grade)}</span>
            <Input
              type="number"
              step="0.01"
              min={0}
              max={100}
              aria-label={`${labelOf(grade)} is worth`}
              value={draft[grade]}
              onChange={(e) => setDraft({ ...draft, [grade]: e.target.value })}
              containerClassName="w-24"
              className="h-8 text-right tabular-nums"
            />
          </div>
        ))}
      </div>
      <div className="flex items-center justify-end gap-3">
        <span className="text-xs text-muted-foreground">Each from 0 to 100</span>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!ready || save.isPending}>Save</Button>
      </div>
    </form>
  );
}

/** What each grade is worth in a KPI Score (#1906). Everyone reads it, a Super Admin sets it. Empty until they do. */
export default function GradePointsSection({ canEdit }) {
  const [editing, setEditing] = useState(false);
  const { data: points, error, refetch } = useQuery({ queryKey: ["commissionGradePoints"], queryFn: () => kpiScoreService.getGradePoints() });
  const saved = Object.fromEntries((points ?? []).map((p) => [p.grade, p.points]));

  return (
    <UsageSection
      title="What each grade is worth"
      description="For the KPI Score, out of 100. A score that is final stays as it is."
      action={canEdit && points && !editing && (
        <Button type="button" variant="outline" size="sm" aria-label="Edit what each grade is worth" onClick={() => setEditing(true)}>
          <Pencil /> Edit
        </Button>
      )}
    >
      {editing ? (
        <EditForm saved={saved} onDone={() => setEditing(false)} />
      ) : error ? (
        <QueryError title="Couldn't load what each grade is worth" onRetry={refetch} className="m-3" />
      ) : points?.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          The grade values are not set yet, so there are no scores. {canEdit ? "Type them with Edit." : "A Super Admin types them here."}
        </p>
      ) : (
        (points ?? []).map((p) => <UsageRow key={p.grade} label={labelOf(p.grade)} meter={<Meter value={p.points} />} value={p.points} />)
      )}
    </UsageSection>
  );
}
