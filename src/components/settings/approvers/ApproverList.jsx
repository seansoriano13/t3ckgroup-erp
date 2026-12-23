import { ArrowUpDown, Info } from "lucide-react";

import { Button } from "@/components/ui/button";
import PeoplePicker from "@/components/ui/PeoplePicker";
import { Tooltip } from "@/components/ui/Tooltip";
import WarningLine from "@/components/ui/WarningLine";
import { APPROVER_LIST_LABELS, APPROVER_LIST_PLACES, APPROVER_LIST_WHO, idsByPlace } from "@/constants/approvers";
import { SELECTOR_TYPES } from "@/utils/resolvePeople";

const asValue = (ids) => ids.map((id) => ({ type: SELECTOR_TYPES.EMPLOYEE, id }));

/** A list whose people each have a place (Commission Final Approvers): one picker per place, and a swap. */
function Places({ listKey, members, onChange, disabled }) {
  const ids = idsByPlace(listKey, members);
  return (
    <div className="space-y-2">
      {APPROVER_LIST_PLACES[listKey].map((place, i) => (
        <div key={place.label} role="group" aria-label={place.label} className="flex flex-wrap items-center gap-2">
          <Tooltip content={place.who}>
            <span tabIndex={0} className="w-24 shrink-0 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              {place.label}
            </span>
          </Tooltip>
          <PeoplePicker
            types={[SELECTOR_TYPES.EMPLOYEE]}
            placeholder="Add person"
            single
            disabled={disabled}
            value={asValue(ids[i] ? [ids[i]] : [])}
            onChange={(selectors) => onChange(listKey, ids.map((id, at) => (at === i ? (selectors[0]?.id ?? null) : id)))}
          />
        </div>
      ))}
      {ids.every(Boolean) ? (
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(listKey, [...ids].reverse())}>
          <ArrowUpDown /> Swap places
        </Button>
      ) : (
        <WarningLine>Both people are needed.</WarningLine>
      )}
    </div>
  );
}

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
      {APPROVER_LIST_PLACES[listKey] ? (
        <Places listKey={listKey} members={members} onChange={onChange} disabled={disabled} />
      ) : (
        <>
          <PeoplePicker
            types={[SELECTOR_TYPES.EMPLOYEE]}
            placeholder="Add person"
            disabled={disabled}
            value={asValue(members.map((m) => m.employeeId))}
            onChange={(selectors) => onChange(listKey, selectors.map((s) => s.id))}
          />
          {members.length === 0 && <p className="text-xs text-muted-foreground">Nobody yet.</p>}
        </>
      )}
    </div>
  );
}
