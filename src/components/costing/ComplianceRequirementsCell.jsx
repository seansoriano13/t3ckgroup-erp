import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import StatusBadge from "../StatusBadge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { FieldBox } from "../ui/FieldBox";
import { Textarea } from "../ui/textarea";
import { DocumentFiles } from "../ipas/DocumentFiles";
import { costingMatrixService } from "../../services/costingMatrixService";
import {
  COMPLIANCE_NOTE_MAX,
  COMPLIANCE_REQUIREMENTS_ANSWER,
  COMPLIANCE_REQUIREMENTS_LABEL,
  COMPLIANCE_REQUIREMENTS_NONE,
  COMPLIANCE_REQUIREMENTS_NOT_ANSWERED,
  SUPPLIER_ANSWER_LABEL,
  SUPPLIER_ANSWER_NOT_ANSWERED,
  SUPPLIER_ANSWER_THEME,
} from "../../constants/costing";
import { refusalMessage } from "./gridFormat";

export const complianceKindsKey = ["costing", "compliance-kinds"];

/** The files of an answer as DocumentFiles reads them: `cr_files` (Compliance Requirements) or `pr_files` (the supplier's). */
const filesOf = (component, column = "cr_files") => (component[column] ?? []).map((file) => ({ id: file.id, url: file.url, fileName: file.file_name }));

/**
 * Runs one save: clears the last error, shows `saving` while it works, then refreshes through `onChanged`. `run` says
 * whether it worked; a refusal lands in `error` in the database's own words.
 */
function useRun(onChanged) {
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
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
  return { run, saving, error, setError };
}

/** A row of choices, one pressed: the answer buttons of both editors. `options` are `[value, label]`. */
function AnswerChoices({ label, options, value, onChange }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <Button key={text} type="button" size="sm" variant={value === option ? "default" : "outline"} aria-pressed={value === option} onClick={() => onChange(option)}>
          {text}
        </Button>
      ))}
    </div>
  );
}

/** Save and Cancel under an editor. */
function SaveCancel({ saving, saveDisabled, onSave, onCancel }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={saving || saveDisabled} onClick={onSave}>
        {saving ? "Saving…" : "Save"}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/**
 * One product's Compliance Requirements (#1582, spec #1579): not answered yet, None needed, or the kinds it needs,
 * with an optional note and certificate files. Everyone who reads the S0 Evaluation reads it; only the named
 * Compliance Officer or a Super Admin writes it (`canWrite`), and the database refuses anyone else. Never called
 * just "Compliance": that is the Technical in-charge's verdict. `onChanged` runs after each save.
 *
 * A product that needs kinds also shows Purchasing's answer for the supplier (#1589): not asked yet, Checking, Supplier
 * has it or Supplier doesn't have it, with a note and the supplier's certificate. The Purchasing side or a Super Admin
 * writes it (`canAnswerSupplier`); the database refuses anyone else.
 */
export default function ComplianceRequirementsCell({ component, canWrite = false, canAnswerSupplier = false, onChanged }) {
  const [editing, setEditing] = useState(false);
  const { run, saving, error, setError } = useRun(onChanged);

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
        {answer === COMPLIANCE_REQUIREMENTS_ANSWER.NONE && <StatusBadge label={COMPLIANCE_REQUIREMENTS_NONE} theme="green" title={COMPLIANCE_REQUIREMENTS_LABEL} />}
        {answer === COMPLIANCE_REQUIREMENTS_ANSWER.KINDS && held.map((id) => <StatusBadge key={id} label={labelOf(id)} theme="amber" title={COMPLIANCE_REQUIREMENTS_LABEL} />)}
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
      {answer === COMPLIANCE_REQUIREMENTS_ANSWER.KINDS && <SupplierAnswer component={component} canWrite={canAnswerSupplier} onChanged={onChanged} />}
    </div>
  );
}

/** Purchasing's answer for the supplier on one product that needs kinds (#1589). */
function SupplierAnswer({ component, canWrite, onChanged }) {
  const [editing, setEditing] = useState(false);
  const { run, saving, error, setError } = useRun(onChanged);
  const [choice, setChoice] = useState(component.pr_answer ?? null);
  const [note, setNote] = useState(component.pr_note ?? "");
  const answer = component.pr_answer ?? null;
  const files = filesOf(component, "pr_files");
  const tooLong = note.length > COMPLIANCE_NOTE_MAX;

  return (
    <div className="space-y-1.5 border-t border-border pt-1.5" data-testid="supplier-answer">
      <p className="text-xs font-medium text-muted-foreground">Purchasing, for the supplier</p>
      {editing && canWrite ? (
        <div className="space-y-2">
          <AnswerChoices
            label={`Supplier answer for ${component.number}`}
            options={[[null, SUPPLIER_ANSWER_NOT_ANSWERED], ...Object.entries(SUPPLIER_ANSWER_LABEL)]}
            value={choice}
            onChange={setChoice}
          />
          <Textarea label="Note (optional)" rows={2} value={note} error={tooLong ? `Up to ${COMPLIANCE_NOTE_MAX} characters.` : undefined} onChange={(event) => setNote(event.target.value)} />
          <SaveCancel
            saving={saving}
            saveDisabled={tooLong}
            onSave={async () => {
              if (await run(() => costingMatrixService.setSupplierAnswer(component.id, { answer: choice, note }))) setEditing(false);
            }}
            onCancel={() => {
              setError(null);
              setEditing(false);
            }}
          />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1">
            {answer === null ? (
              <StatusBadge label={SUPPLIER_ANSWER_NOT_ANSWERED} theme="mauve" title="Purchasing's answer" />
            ) : (
              <StatusBadge label={SUPPLIER_ANSWER_LABEL[answer]} theme={SUPPLIER_ANSWER_THEME[answer]} title="Purchasing's answer" />
            )}
          </div>
          {String(component.pr_note ?? "").trim() && <p className="whitespace-pre-line break-words text-xs text-foreground">{component.pr_note}</p>}
          {(canWrite || files.length > 0) && (
            <DocumentFiles
              align="start"
              label={`Supplier certificate of ${component.number}`}
              files={files}
              canChange={canWrite && !saving}
              onAdd={(picked) =>
                run(async () => {
                  for (const file of picked) await costingMatrixService.addSupplierFile(component.id, file);
                })
              }
              onRemove={(file) => run(() => costingMatrixService.removeSupplierFile(component.id, file.id))}
            />
          )}
          {canWrite && (
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-xs font-medium underline underline-offset-4"
              aria-label={`Answer for the supplier on ${component.number}`}
              onClick={() => {
                setChoice(component.pr_answer ?? null);
                setNote(component.pr_note ?? "");
                setEditing(true);
              }}
            >
              {answer === null ? "Answer" : "Change"}
            </Button>
          )}
        </>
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
  const tooLong = note.length > COMPLIANCE_NOTE_MAX;
  const needsKind = answer === COMPLIANCE_REQUIREMENTS_ANSWER.KINDS && picked.size === 0;
  const toggle = (id, on) =>
    setPicked((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="space-y-2" data-testid="compliance-requirements-editor">
      <AnswerChoices
        label={`${COMPLIANCE_REQUIREMENTS_LABEL} for ${component.number}`}
        options={[
          [null, COMPLIANCE_REQUIREMENTS_NOT_ANSWERED],
          [COMPLIANCE_REQUIREMENTS_ANSWER.NONE, COMPLIANCE_REQUIREMENTS_NONE],
          [COMPLIANCE_REQUIREMENTS_ANSWER.KINDS, "Needs kinds"],
        ]}
        value={answer}
        onChange={setAnswer}
      />
      {answer === COMPLIANCE_REQUIREMENTS_ANSWER.KINDS &&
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
        error={tooLong ? `Up to ${COMPLIANCE_NOTE_MAX} characters.` : undefined}
        onChange={(event) => setNote(event.target.value)}
      />
      {needsKind && <p className="text-xs text-muted-foreground">Pick at least one kind.</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <SaveCancel saving={saving} saveDisabled={tooLong || needsKind} onSave={() => onSave({ answer, kindIds: [...picked], note })} onCancel={onCancel} />
    </div>
  );
}
