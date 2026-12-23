import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Upload } from "lucide-react";
import toast from "react-hot-toast";
import ModalShell from "@/components/ui/ModalShell";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import QueryError from "@/components/ui/QueryError";
import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/Tooltip";
import WarningLine from "@/components/ui/WarningLine";
import { useAuth } from "@/context/AuthContext";
import { companyFormsService } from "@/services/companyFormsService";
import { formatDateWith } from "@/utils/formatDate";
import FormDownload from "./FormDownload";

const FIELDS = [
  { key: "name", label: "Name", required: true },
  { key: "code", label: "Code" },
  { key: "revision", label: "Revision" },
  { key: "department", label: "Department" },
];
const CAPTION = "text-label font-bold uppercase tracking-widest text-muted-foreground";

const formatWhen = (iso) =>
  iso ? formatDateWith(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }, { time: true }) : "Not set";

function FilePick({ file, onPick, disabled }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <FileInput onFiles={([picked]) => onPick(picked)} disabled={disabled} size="sm">
        <Upload size={14} /> {file ? "Change file" : "Pick file"}
      </FileInput>
      {file && <span className="min-w-0 truncate text-xs">{file.name}</span>}
    </div>
  );
}

/** Earlier revisions and history lines of one form. */
function FormHistory({ formId }) {
  const { data, isError, refetch } = useQuery({
    queryKey: ["companyFormHistory", formId],
    queryFn: () => companyFormsService.history(formId),
  });
  if (isError) return <QueryError title="The history could not be loaded." onRetry={refetch} />;
  if (!data) return null;
  return (
    <>
      <section className="space-y-2 border-t border-border pt-3">
        <h3 className={CAPTION}>Earlier revisions</h3>
        {data.revisions.length === 0 && <p className="text-xs text-muted-foreground">None.</p>}
        <ul className="space-y-2">
          {data.revisions.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 text-xs">
              <span className="min-w-0">
                <span className="block font-semibold text-foreground">
                  Revision {r.revision || "Not set"} · Code {r.code || "Not set"}
                </span>
                <span className="block text-muted-foreground">
                  From {formatWhen(r.used_from)} to {formatWhen(r.used_until)}
                </span>
              </span>
              {r.file_path ? (
                <FormDownload file={r} label={`Download ${r.file_name}`} />
              ) : (
                <span className="shrink-0 text-muted-foreground">No file</span>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-2 border-t border-border pt-3">
        <h3 className={CAPTION}>History</h3>
        {data.events.length === 0 && <p className="text-xs text-muted-foreground">No changes yet.</p>}
        <ul className="space-y-1.5">
          {data.events.map((e) => (
            <li key={e.id} className="text-xs">
              <span className="text-foreground">
                {e.actor?.name || "Someone"} {e.line}
              </span>
              <span className="block text-muted-foreground">{formatWhen(e.created_at)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/**
 * HR and Super Admin add a form (no `form`), or open one to change its details, put up a new revision, see what it
 * was before, or retire it (#1841). A form the app prints cannot be retired (#1843). A retired form opens
 * read-only; there is no way back onto the list.
 */
export default function FormDialog({ form, onClose }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  // Only what was typed is held; the rest follows the form, so a new revision never gets saved back over.
  const [edits, setEdits] = useState({});
  const values = Object.fromEntries(FIELDS.map((f) => [f.key, edits[f.key] ?? form?.[f.key] ?? ""]));
  const [file, setFile] = useState(null);
  const [newRevision, setNewRevision] = useState("");
  const [retiring, setRetiring] = useState(false);
  const [busy, setBusy] = useState(false);

  const changed = FIELDS.some((f) => values[f.key] !== (form?.[f.key] ?? ""));
  const nameOk = values.name.trim() !== "";
  const retired = !!form?.retired_at;
  // A new revision is being put together: say what it would leave empty.
  const starting = !!file || !!newRevision.trim();

  const run = async (action, done, after = onClose) => {
    setBusy(true);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ["companyForms"] });
      if (form) await queryClient.invalidateQueries({ queryKey: ["companyFormHistory", form.id] });
      toast.success(done);
      after();
    } catch (err) {
      toast.error(err.message || "The forms list could not be changed.");
    } finally {
      setBusy(false);
    }
  };

  const submit = (e) => {
    e.preventDefault();
    if (!nameOk || retired) return;
    if (form) run(() => companyFormsService.edit(form.id, values), "Saved.");
    else run(() => companyFormsService.add({ ...values, file, employeeId: user?.id }), "Form added.");
  };

  // The dialog stays open, so details typed and not yet saved are still there.
  const putUpRevision = () =>
    run(
      async () => {
        await companyFormsService.newRevision(form.id, { revision: newRevision, file, employeeId: user?.id });
        // Right at once, so the old number is not on screen to be saved back even if the reload fails.
        queryClient.setQueriesData({ queryKey: ["companyForms"] }, (forms) =>
          forms?.map((f) => (f.id === form.id ? { ...f, revision: newRevision.trim() || null } : f)),
        );
      },
      "New revision put up.",
      () => {
        setFile(null);
        setNewRevision("");
        setEdits((cur) => ({ ...cur, revision: undefined }));
      },
    );

  return (
    <>
      <ModalShell
        open
        onOpenChange={(next) => !next && !busy && onClose()}
        badge={<FileText size={11} />}
        badgeClassName="bg-muted text-muted-foreground"
        crumbs={["Forms", form ? form.name : "Add form"]}
        dirty={!busy && (changed || !!file || !!newRevision)}
        discardWhat="change"
        onSubmit={submit}
        cancelLabel={retired ? "Close" : undefined}
        footerStart={
          form &&
          !retired && (
            <Tooltip
              content={
                form.print_key
                  ? "The app prints this form, so it cannot be retired."
                  : "Takes the form off the list. Its history is kept."
              }
            >
              {/* The span keeps the reason reachable: a disabled button gets no hover or focus. */}
              <span className="inline-flex" tabIndex={form.print_key ? 0 : undefined}>
                <Button type="button" variant="destructive" size="sm" onClick={() => setRetiring(true)} disabled={busy || !!form.print_key}>
                  Retire form
                </Button>
              </span>
            </Tooltip>
          )
        }
        actions={
          !retired && (
            <Button type="submit" variant="primary" disabled={busy || !nameOk || (!!form && !changed)}>
              {form ? "Save details" : "Add form"}
            </Button>
          )
        }
      >
        {retired && <p className="text-xs text-muted-foreground">Retired {formatWhen(form.retired_at)}.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <FieldBox key={f.key} label={f.label} required={f.required} bare htmlFor={`company-form-${f.key}`}>
              <Input
                id={`company-form-${f.key}`}
                value={values[f.key]}
                onChange={(e) => setEdits((cur) => ({ ...cur, [f.key]: e.target.value }))}
                readOnly={retired}
                maxLength={200}
                placeholder={f.required ? undefined : "Not set"}
                disabled={busy}
              />
            </FieldBox>
          ))}
        </div>

        {!form && (
          <div className="space-y-1.5">
            <h3 className={CAPTION}>Blank form</h3>
            <FilePick file={file} onPick={setFile} disabled={busy} />
          </div>
        )}

        {form && (
          <>
            <section className="space-y-2 border-t border-border pt-3">
              <h3 className={CAPTION}>Current file</h3>
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="min-w-0 truncate">{form.file_name || "Not set"}</span>
                {form.file_path && <FormDownload file={form} label={`Download ${form.file_name}`} />}
              </div>
              {!retired && (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <FilePick file={file} onPick={setFile} disabled={busy} />
                    <Input
                      value={newRevision}
                      onChange={(e) => setNewRevision(e.target.value)}
                      // Enter here must not save the details above.
                      onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                      aria-label="New revision number"
                      placeholder="New revision number"
                      containerClassName="w-48"
                      disabled={busy}
                    />
                    <Tooltip content="The current file and revision move to Earlier revisions.">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy || (!file && !newRevision.trim())}
                        onClick={putUpRevision}
                      >
                        Put up new revision
                      </Button>
                    </Tooltip>
                  </div>
                  <div role="status">
                    <WarningLine>
                      {starting && !file && form.file_path && "No file picked, so the blank form will be “Not set”."}
                    </WarningLine>
                    <WarningLine>
                      {starting && !newRevision.trim() && form.revision && "No revision number typed, so the revision will be “Not set”."}
                    </WarningLine>
                  </div>
                </>
              )}
            </section>
            <FormHistory formId={form.id} />
          </>
        )}
      </ModalShell>
      {form && (
        <ConfirmDialog
          open={retiring}
          onOpenChange={setRetiring}
          title={`Retire ${form.name}?`}
          description="It leaves the list and can no longer be downloaded by employees."
          confirmLabel="Retire"
          tone="destructive"
          layer="dialog-over"
          onConfirm={() => run(() => companyFormsService.retire(form.id), "Form retired.")}
        />
      )}
    </>
  );
}
