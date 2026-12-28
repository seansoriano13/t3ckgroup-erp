import { useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import PeoplePicker from "../../ui/PeoplePicker";
import { Tooltip } from "../../ui/Tooltip";
import { useEmployees } from "../../../hooks/useEmployees";
import { holdersProblem } from "../../../utils/commissionHolders";
import { SELECTOR_TYPES } from "../../../utils/resolvePeople";

const DAY_FIELDS = [
  { field: "startsOn", label: "Start day", hint: "The first day they hold it. Leave it empty for from the beginning." },
  { field: "endsOn", label: "End day", hint: "The last day they hold it. Leave it empty while they still hold it." },
];

/**
 * Who holds one Commission Position, and how they split it. With no percentages
 * typed they split it evenly; typed ones are all or none and add up to 100.
 * `withDays` (the company's holders) adds each holder's start and end day, and
 * the percentages must then add up on every day.
 * `saved` is [{ employeeId, percent, startsOn, endsOn }]; `onSave` gets the same
 * shape, without the days when `withDays` is off.
 */
export default function HoldersEditor({ positionName, saved, saving, withDays = false, onSave, onCancel }) {
  const { data: employees = [] } = useEmployees();
  const nextKey = useRef(saved.length);
  const [draft, setDraft] = useState(() =>
    saved.map((h, key) => ({ key, employeeId: h.employeeId, name: h.name, removed: h.removed, percent: h.percent ?? "", startsOn: h.startsOn ?? "", endsOn: h.endsOn ?? "" })),
  );
  const nameOf = (row) => employees.find((e) => e.id === row.employeeId)?.name ?? row.name ?? "Former employee";

  const several = draft.length > 1;
  const typed = several ? draft.filter((h) => h.percent !== "") : [];
  const next = draft.map((h) => ({
    employeeId: h.employeeId,
    percent: several && h.percent !== "" ? Number(h.percent) : null,
    ...(withDays ? { startsOn: h.startsOn || null, endsOn: h.endsOn || null } : {}),
  }));
  const problem = holdersProblem(next);
  const total = typed.reduce((sum, h) => sum + Number(h.percent), 0);

  const newRow = (employeeId) => ({ key: nextKey.current++, employeeId, percent: "", startsOn: "", endsOn: "" });
  const pick = (selectors) => setDraft(selectors.map((s) => draft.find((h) => h.employeeId === s.id) ?? newRow(s.id)));
  // With days the same person can be on the list twice, so the picker only adds.
  const add = (selectors) => setDraft([...draft, ...selectors.map((s) => newRow(s.id))]);
  const patch = (key, change) => setDraft(draft.map((h) => (h.key === key ? { ...h, ...change } : h)));

  return (
    <div className="space-y-2">
      <PeoplePicker
        value={withDays ? [] : draft.map((h) => ({ type: SELECTOR_TYPES.EMPLOYEE, id: h.employeeId }))}
        onChange={withDays ? add : pick}
        types={[SELECTOR_TYPES.EMPLOYEE]}
        placeholder="Add holder"
      />
      {(several || withDays) && draft.length > 0 && (
        <div className={withDays ? "divide-y divide-border/60" : "space-y-1.5"}>
          {draft.map((h) => (
            <div key={h.key} className={withDays ? "space-y-1.5 py-2 first:pt-0" : ""}>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-muted-foreground">
                  {nameOf(h)}
                  {h.removed && " (removed)"}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {several && (
                    <>
                      <Input
                        type="number"
                        step="0.001"
                        min={0}
                        max={100}
                        placeholder="Even"
                        aria-label={`${nameOf(h)} percent of ${positionName}`}
                        value={h.percent}
                        onChange={(e) => patch(h.key, { percent: e.target.value })}
                        containerClassName="w-20"
                        className="text-right tabular-nums"
                      />
                      <span className="text-xs text-muted-foreground">%</span>
                    </>
                  )}
                  {withDays && (
                    <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${nameOf(h)}`} onClick={() => setDraft(draft.filter((row) => row.key !== h.key))}>
                      <X />
                    </Button>
                  )}
                </span>
              </div>
              {withDays && (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2">
                  {DAY_FIELDS.map(({ field, label, hint }) => (
                    <div key={field} className="space-y-0.5">
                      <Tooltip content={hint}>
                        <span className="text-xs text-muted-foreground">{label}</span>
                      </Tooltip>
                      <Input
                        type="date"
                        aria-label={`${nameOf(h)} ${label.toLowerCase()} as ${positionName}`}
                        value={h[field]}
                        onChange={(e) => patch(h.key, { [field]: e.target.value })}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {problem ? (
          <span role="alert" className="text-xs font-semibold tabular-nums text-destructive">{problem}</span>
        ) : (
          typed.length > 0 && !withDays && <span className="text-xs tabular-nums text-muted-foreground">Total {total.toFixed(2)}%</span>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="button" size="sm" disabled={Boolean(problem) || saving} onClick={() => onSave(next)}>
          Save holders
        </Button>
      </div>
    </div>
  );
}
