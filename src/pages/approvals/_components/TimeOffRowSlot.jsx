import { DetailRow, DetailSection } from "@/components/ui/DetailParts";
import { Input } from "@/components/ui/input";
import TabGroup from "@/components/ui/TabGroup";
import { CAPTION_BASE } from "@/lib/captionStyle";

/**
 * The part of the review panel that is particular to Overtime and Undertime (#1524): what was asked for. The steps,
 * who answered and why come from the shared panel, so a head's no and its reason show there beside HR's step.
 */
export function TimeOffRowSlot({ item }) {
  return (
    <DetailSection title="Request">
      <dl className="divide-y divide-border/70">
        <DetailRow label="What">{item.title}</DetailRow>
        <DetailRow label="When">{item.ref}</DetailRow>
      </dl>
    </DetailSection>
  );
}

const CREDITS = [
  { value: "offset", label: "Credit as Offset" },
  { value: "paid", label: "Pay as overtime" },
];

function HrAnswerDetail({ credit, stepKey, value, onChange }) {
  if (stepKey !== "hr") return null;
  return (
    <div className="space-y-3">
      {credit && (
        <div className="space-y-1.5">
          <span className={`${CAPTION_BASE} tracking-wider text-muted-foreground`}>Hours are</span>
          <TabGroup
            tabs={CREDITS}
            activeTab={value.credit ?? null}
            onChange={(next) => onChange({ ...value, credit: next })}
            label="How the approved hours are credited"
            size="sm"
          />
        </div>
      )}
      <Input
        label="Approved hours"
        type="number"
        step="0.5"
        min="0"
        placeholder="All the hours asked for"
        value={value.approved_hours ?? ""}
        onChange={(e) => onChange({ ...value, approved_hours: e.target.value })}
      />
    </div>
  );
}

/**
 * What HR's yes carries. Overtime says how the hours are credited (to the Offset balance, or paid) and may approve
 * more or fewer hours than asked, since HR decides; undertime may approve fewer hours. The department head's yes carries nothing.
 */
export function OvertimeAnswerDetail(props) {
  return <HrAnswerDetail credit {...props} />;
}

/**
 * Undertime and Offset: HR's yes may approve a different number of hours than asked (#1526 for Offset, as on the HR
 * page). Offset may go over the request too; the employee's balance is the only ceiling.
 */
export function ApprovedHoursAnswerDetail(props) {
  return <HrAnswerDetail credit={false} {...props} />;
}

export const UndertimeAnswerDetail = ApprovedHoursAnswerDetail;
