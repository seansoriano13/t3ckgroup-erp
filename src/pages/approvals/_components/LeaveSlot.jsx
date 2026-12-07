import { DetailRow, DetailSection } from "@/components/ui/DetailParts";

/**
 * The part of the review panel that is particular to Time off (#1523): what was asked for. The steps, who
 * answered and why come from the shared panel, so a head's no and its reason show there beside HR's step.
 */
export function LeaveSlot({ item }) {
  return (
    <DetailSection title="Request">
      <dl className="divide-y divide-border/70">
        <DetailRow label="What">{item.title}</DetailRow>
        <DetailRow label="When">{item.ref}</DetailRow>
      </dl>
    </DetailSection>
  );
}
