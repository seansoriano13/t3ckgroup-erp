import { DetailRow, DetailSection } from "@/components/ui/DetailParts";

/**
 * The part of the review panel particular to Group Tasks (#1522): what it is. The steps, who answered and why
 * come from the shared panel. The Evaluator rates in the Group Task's own window (use Open full above).
 */
export function GroupTaskSlot({ item }) {
  return (
    <DetailSection title="Group Task">
      <dl className="divide-y divide-border/70">
        <DetailRow label="Group Task">
          <span className="break-words">{item.title}</span>
        </DetailRow>
        {item.stepKey === "rate" && <DetailRow label="To do">Rate every member in the Group Task window (Open full).</DetailRow>}
      </dl>
    </DetailSection>
  );
}
