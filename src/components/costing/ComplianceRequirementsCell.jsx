import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import StatusBadge from "../StatusBadge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { FieldBox } from "../ui/FieldBox";
import { Textarea } from "../ui/textarea";
import { DocumentFiles } from "../ipas/DocumentFiles";
import { costingMatrixService } from "../../services/costingMatrixService";
import { COMPLIANCE_REQUIREMENTS_LABEL, COMPLIANCE_REQUIREMENTS_NONE, COMPLIANCE_REQUIREMENTS_NOT_ANSWERED } from "../../constants/costing";
import { refusalMessage } from "./gridFormat";

const NOTE_MAX = 500;

export const complianceKindsKey = ["costing", "compliance-kinds"];

/** The files of an answer as DocumentFiles reads them. */
const filesOf = (component) => (component.cr_files ?? []).map((file) => ({ id: file.id, url: file.url, fileName: file.file_name }));

/**
 * One product's Compliance Requirements (#1582, spec #1579): not answered yet, None needed, or the kinds it needs,
 * with an optional note and certificate files. Everyone who reads the S0 Evaluation reads it; only the named
 * Compliance Officer or a Super Admin writes it (`canWrite`), and the database refuses anyone else. Never called
 * just "Compliance": that is the Technical in-charge's verdict. `onChanged` runs after each save.
 */
export default function ComplianceRequirementsCell({ component, canWrite = false, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const kinds = useQuery({
    queryKey: complianceKindsKey,
    queryFn: () => costingMatrixService.complianceKinds(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const kindList = kinds.data ?? [];
  const held = component.cr_kind_ids ?? [];
  const labelOf = (id) => kindList.find((kind) => kind.id === id)?.label ?? "A kind";
  const answer = component.cr_answer ?? null;
  const note = String(component.cr_note ?? "").trim();
  const files = filesOf(component);

  const run = async (work) => {
    setError(null);
    setSaving(true);
    try {
      await work();
      await onChanged?.();
      return true;
    } catch (err) {
      setError(refusalMessage(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const attach = (picked) =>
    run(async () => {
      for (const file of picked) await costingMatrixService.addRequirementFile(component.id, file);
    });
  const detach = (file) => run(() => costingMatrixService.removeRequirementFile(component.id, file.id));

  const papers =
    canWrite || files.length > 0 ? (
      <DocumentFiles align="start" label={`${COMPLIANCE_REQUIREMENTS_LABEL} of ${component.number}`} files={files} canChange={canWrite && !saving} onAdd={attach} onRemove={detach} />
    ) : null;

  if (editing && canWrite) {
    return (
      <Editor
        component={component}
        kindList={kindList}
        kindsFailed={kinds.isError}
        saving={saving}
        error={error}
        onCancel={() => {
          setError(null);
          setEditing(false);
        }}
        onSave={async (next) => {
          if (await run(() => costingMatrixService.setComplianceRequirements(component.id, next))) setEditing(false);
        }}
      />
    );
  }

  return (
    <div className="space-y-1.5" data-testid="compliance-requirements">
      <div className="flex flex-wrap items-center gap-1">
        {answer === null && <StatusBadge label={COMPLIANCE_REQUIREMENTS_NOT_ANSWERED} theme="mauve" title={COMPLIANCE_REQUIREMENTS_LABEL} />}
        {answer === "none" && <StatusBadge label={COMPLIANCE_REQUIREMENTS_NONE} theme="green" title={COMPLIANCE_REQUIREMENTS_LABEL} />}
        {answer === "kinds" && held.map((id) => <StatusBadge key={id} label={labelOf(id)} theme="amber" title={COMPLIANCE_REQUIREMENTS_LABEL} />)}
      </div>
      {note && <p className="whitespace-pre-line break-words text-xs text-foreground">{component.cr_note}</p>}
      {papers}
      {canWrite && (
        <Button type="button" variant="link" className="h-auto p-0 text-xs font-medium underline underline-offset-4" aria-label={`Answer ${COMPLIANCE_REQUIREMENTS_LABEL} for ${component.number}`} onClick={() => setEditing(true)}>
          {answer === null ? "Answer" : "Change"}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function Editor({ component, kindList, kindsFailed, saving, error, onCancel, onSave }) {
  const [answer, setAnswer] = useState(component.cr_answer ?? null);
  const [picked, setPicked] = useState(() => new Set(component.cr_kind_ids ?? []));
  const [note, setNote] = useState(component.cr_note ?? "");
  const held = new Set(component.cr_kind_ids ?? []);
  // New answers are offered the active kinds only; a retired kind the product already holds stays on the list.
  const choices = kindList.filter((kind) => kind.active || held.has(kind.id));
  const tooLong = note.length > NOTE_MAX;
  const needsKind = answer === "kinds" && picked.size === 0;
  const toggle = (id, on) =>
    setPicked((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="space-y-2" data-testid="compliance-requirements-editor">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={`${COMPLIANCE_REQUIREMENTS_LABEL} for ${component.number}`}>
        {[
          [null, COMPLIANCE_REQUIREMENTS_NOT_ANSWERED],
          ["none", COMPLIANCE_REQUIREMENTS_NONE],
          ["kinds", "Needs kinds"],
        ].map(([value, label]) => (
          <Button key={label} type="button" size="sm" variant={answer === value ? "default" : "outline"} aria-pressed={answer === value} onClick={() => setAnswer(value)}>
            {label}
          </Button>
        ))}
      </div>
      {answer === "kinds" &&
        (kindsFailed ? (
          <p className="text-xs font-medium text-destructive">The kinds could not be loaded.</p>
        ) : (
          <ul className="space-y-1">
            {choices.map((kind) => (
              <li key={kind.id}>
                <FieldBox inline>
                  <Checkbox checked={picked.has(kind.id)} onCheckedChange={(on) => toggle(kind.id, on === true)} />
                  <span className="text-sm text-foreground">{kind.active ? kind.label : `${kind.label} (retired)`}</span>
                </FieldBox>
              </li>
            ))}
          </ul>
        ))}
      <Textarea
        label="Note (optional)"
        rows={2}
        value={note}
        error={tooLong ? `Up to ${NOTE_MAX} characters.` : undefined}
        onChange={(event) => setNote(event.target.value)}
      />
      {needsKind && <p className="text-xs text-muted-foreground">Pick at least one kind.</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={saving || tooLong || needsKind} onClick={() => onSave({ answer, kindIds: [...picked], note })}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
