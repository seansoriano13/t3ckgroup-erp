import { useQuery } from "@tanstack/react-query";
import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { CAPTION_BASE } from "@/lib/captionStyle";
import GradeSelector from "../../../components/GradeSelector.jsx";
import { taskService } from "../../../services/taskService";

/**
 * The parts of the review panel particular to tasks (#1521): what the task is, and the head's grade picker. At HR's
 * step it also shows the head's grade and remarks, which HR's verification makes count (#1526), as the old HR
 * panel did. The steps, who answered and why come from the shared panel.
 */
export function TaskSlot({ item }) {
  const atHr = item.stepKey === "verify";
  // The same read and key as the task window, so opening it after is instant.
  const task = useQuery({
    queryKey: ["globalTask", item.recordId],
    queryFn: () => taskService.getTaskById(item.recordId),
    enabled: atHr,
  });
  const graded = task.data?.grade >= 1 && task.data?.grade <= 5;

  return (
    <DetailSection title="Task">
      <dl className="divide-y divide-border/70">
        <DetailRow label="Logged">{item.ref}</DetailRow>
        <DetailRow label="Task">
          <span className="break-words">{item.title}</span>
        </DetailRow>
        {atHr && task.isLoading && (
          <DetailRow label="Head grade">
            <span className="text-muted-foreground">Loading…</span>
          </DetailRow>
        )}
        {atHr && task.isError && (
          <DetailRow label="Head grade">
            <span className="text-muted-foreground">Could not be loaded. Open the task to see it.</span>
          </DetailRow>
        )}
        {atHr && task.isSuccess && (
          <>
            <DetailRow label="Head grade">
              {graded ? (
                <div className="space-y-1">
                  <div className="w-44" aria-hidden="true">
                    <GradeSelector grade={task.data.grade} finalized compact />
                  </div>
                  <span className="sr-only">Grade {task.data.grade} of 5</span>
                  <p className="text-xs text-muted-foreground">by {task.data.evaluatedByName || "the head"}</p>
                </div>
              ) : (
                <span className="italic text-muted-foreground">No grade.</span>
              )}
            </DetailRow>
            <DetailRow label="Head remarks">
              {task.data.remarks ? (
                <span className="whitespace-pre-wrap break-words">{task.data.remarks}</span>
              ) : (
                <span className="italic text-muted-foreground">No remarks.</span>
              )}
            </DetailRow>
          </>
        )}
      </dl>
    </DetailSection>
  );
}

/** The grade a head gives with a yes (1 to 5). HR's step carries nothing more. */
export function TaskAnswerDetail({ stepKey, value, onChange }) {
  if (stepKey !== "grade") return null;
  return (
    <div className="space-y-1.5">
      <span className={`${CAPTION_BASE} tracking-wider text-muted-foreground`}>Grade</span>
      <GradeSelector grade={value.grade ?? null} onSelect={(g) => onChange({ ...value, grade: g })} canEvaluate />
    </div>
  );
}

