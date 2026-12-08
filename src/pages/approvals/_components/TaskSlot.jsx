import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { CAPTION_BASE } from "@/lib/captionStyle";
import GradeSelector from "../../../components/GradeSelector.jsx";

/**
 * The parts of the review panel particular to tasks (#1521): what the task is, and the head's grade picker.
 * The steps (the head's grade, then HR's verification), who answered and why come from the shared panel.
 */
export function TaskSlot({ item }) {
  return (
    <DetailSection title="Task">
      <dl className="divide-y divide-border/70">
        <DetailRow label="Logged">{item.ref}</DetailRow>
        <DetailRow label="Task">
          <span className="break-words">{item.title}</span>
        </DetailRow>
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

