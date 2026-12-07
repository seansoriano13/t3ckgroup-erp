import { Info } from "lucide-react";

import PeoplePicker from "@/components/ui/PeoplePicker";
import { Tooltip } from "@/components/ui/Tooltip";
import { APPROVER_LIST_LABELS, APPROVER_LIST_WHO } from "@/constants/approvers";
import { SELECTOR_TYPES } from "@/utils/resolvePeople";

/** One approver list: its name, what being on it lets someone do (on hover), and the people on it. */
export default function ApproverList({ listKey, members = [], onChange, disabled = false }) {
  return (
    <div className="space-y-1.5" data-testid={`approver-list-${listKey}`}>
      <div className="flex items-center gap-1.5">
        <p className="text-xs font-medium text-foreground">{APPROVER_LIST_LABELS[listKey] ?? listKey}</p>
        <Tooltip content={APPROVER_LIST_WHO[listKey]} side="right">
          <span tabIndex={0} aria-label={`About ${APPROVER_LIST_LABELS[listKey] ?? listKey}`} className="text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <Info size={13} />
          </span>
        </Tooltip>
      </div>
      <PeoplePicker
        types={[SELECTOR_TYPES.EMPLOYEE]}
        placeholder="Add person"
        disabled={disabled}
        value={members.map((m) => ({ type: SELECTOR_TYPES.EMPLOYEE, id: m.employeeId }))}
        onChange={(selectors) => onChange(listKey, selectors.map((s) => s.id))}
      />
      {members.length === 0 && <p className="text-xs text-muted-foreground">Nobody yet.</p>}
    </div>
  );
}
