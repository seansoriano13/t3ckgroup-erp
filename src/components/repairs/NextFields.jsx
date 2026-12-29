import { useQuery } from "@tanstack/react-query";

import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { repairService } from "@/services/repairService";

import { repairKeys } from "./repairKeys";

const NOBODY = "__nobody__";

/** Who has it, what happens next and on which day. `value` is `{ holderId, nextStep, nextDate }`. */
export default function NextFields({ value, onChange, holderName }) {
  const { data: people = [] } = useQuery({ queryKey: repairKeys.people, queryFn: () => repairService.people() });
  const options = [
    { value: NOBODY, label: "Nobody yet" },
    ...people.map((p) => ({ value: p.id, label: p.name })),
  ];
  // Someone who has since left the list still shows by name.
  if (value.holderId && !people.some((p) => p.id === value.holderId)) {
    options.push({ value: value.holderId, label: holderName ?? "Someone" });
  }

  return (
    <div className="space-y-3">
      <FieldBox label="Who has it" bare>
        <SearchSelect
          aria-label="Who has it"
          options={options}
          value={value.holderId ?? NOBODY}
          onChange={(next) => onChange({ ...value, holderId: next === NOBODY ? null : next })}
        />
      </FieldBox>
      <FieldBox label="Next step" bare>
        <Input aria-label="Next step" value={value.nextStep ?? ""} onChange={(e) => onChange({ ...value, nextStep: e.target.value })} />
      </FieldBox>
      <FieldBox label="Day" bare>
        <Input type="date" aria-label="Day" value={value.nextDate ?? ""} onChange={(e) => onChange({ ...value, nextDate: e.target.value })} />
      </FieldBox>
    </div>
  );
}
