import { useState } from "react";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import PeoplePicker from "../../ui/PeoplePicker";
import { useEmployees } from "../../../hooks/useEmployees";
import { SELECTOR_TYPES } from "../../../utils/resolvePeople";

/**
 * Who holds one Commission Position, and how they split it. With no percentages
 * typed they split it evenly; typed ones are all or none and add up to 100.
 * `saved` is [{ employeeId, percent }]; `onSave` gets the same shape.
 */
export default function HoldersEditor({ positionName, saved, saving, onSave, onCancel }) {
  const { data: employees = [] } = useEmployees();
  const [draft, setDraft] = useState(() => saved.map((h) => ({ employeeId: h.employeeId, percent: h.percent ?? "" })));
  const nameOf = (id) => employees.find((e) => e.id === id)?.name ?? "Former employee";

  const several = draft.length > 1;
  const typed = several ? draft.filter((h) => h.percent !== "") : [];
  const total = typed.reduce((sum, h) => sum + Number(h.percent), 0);
  const valid =
    typed.length === 0 ||
    (typed.length === draft.length && Math.abs(total - 100) <= 0.01 && typed.every((h) => Number(h.percent) >= 0 && Number(h.percent) <= 100));

  const pick = (selectors) => setDraft(selectors.map((s) => draft.find((h) => h.employeeId === s.id) ?? { employeeId: s.id, percent: "" }));
  const setPercent = (id, percent) => setDraft(draft.map((h) => (h.employeeId === id ? { ...h, percent } : h)));

  return (
    <div className="space-y-2">
      <PeoplePicker
        value={draft.map((h) => ({ type: SELECTOR_TYPES.EMPLOYEE, id: h.employeeId }))}
        onChange={pick}
        types={[SELECTOR_TYPES.EMPLOYEE]}
        placeholder="Add holder"
      />
      {several && (
        <div className="space-y-1.5">
          {draft.map((h) => (
            <div key={h.employeeId} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate text-muted-foreground">{nameOf(h.employeeId)}</span>
              <span className="flex items-center gap-1">
                <Input
                  type="number"
                  step="0.001"
                  min={0}
                  max={100}
                  placeholder="Even"
                  aria-label={`${nameOf(h.employeeId)} percent of ${positionName}`}
                  value={h.percent}
                  onChange={(e) => setPercent(h.employeeId, e.target.value)}
                  containerClassName="w-20"
                  className="text-right tabular-nums"
                />
                <span className="text-xs text-muted-foreground">%</span>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {typed.length > 0 && (
          <span className={`text-xs tabular-nums ${valid ? "text-muted-foreground" : "font-semibold text-destructive"}`}>
            Total {total.toFixed(2)}%{!valid && ": give every holder a percentage, adding to 100%"}
          </span>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button
          type="button"
          size="sm"
          disabled={!valid || saving}
          onClick={() => onSave(draft.map((h) => ({ employeeId: h.employeeId, percent: typed.length ? Number(h.percent) : null })))}
        >
          Save holders
        </Button>
      </div>
    </div>
  );
}
