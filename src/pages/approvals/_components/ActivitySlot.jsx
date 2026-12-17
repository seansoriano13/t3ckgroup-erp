import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { SeriesDatesSection } from "./SeriesDatesSection";

/**
 * The part of the review panel that is particular to Activities (#1515): what was asked for. The step, who
 * answered and why come from the shared panel.
 */
export function ActivitySlot({ item }) {
  return (
    <>
      <DetailSection title="Activity">
        <dl className="divide-y divide-border/70">
          <DetailRow label="When">{item.ref}</DetailRow>
          <DetailRow label="Purpose">
            <span className="break-words">{item.title}</span>
          </DetailRow>
        </dl>
      </DetailSection>
      <SeriesDatesSection requestId={item.recordId} />
    </>
  );
}
