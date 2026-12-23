import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Megaphone } from "lucide-react";
import ModalShell from "@/components/ui/ModalShell";
import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { RequiredMark } from "@/components/ui/RequiredMark";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { memoService, isWholeHours, MEMO_MAX_PINNED_HOURS, MEMO_MIN_PINNED_HOURS } from "@/services/memoService";
import { useAuth } from "@/context/AuthContext";
import MemoDocumentField from "./MemoDocumentField";
import MemoPicturesField from "./MemoPicturesField";
import { useMemoPictures } from "./useMemoPictures";

const KINDS = [
  { value: "small", label: "Small fix", hint: "Same Version. Nobody signs again, and the change is kept in the edit record." },
  { value: "new", label: "New version", hint: "The next Version. Everyone in the audience signs it again, and it is pinned again from now." },
];

/** The form itself, mounted fresh for each Memo so it starts from that Memo's words. */
function EditMemoForm({ memo, onOpenChange }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const version = memo.version;
  const [subject, setSubject] = useState(version?.subject ?? "");
  const [body, setBody] = useState(version?.body ?? "");
  const [hours, setHours] = useState(String(memo.pinned_hours));
  const [file, setFile] = useState(null);
  const [fileStatus, setFileStatus] = useState("ready");
  const [dropped, setDropped] = useState(false); // the current document was removed
  const pictures = useMemoPictures(version?.pictures ?? []);
  const [kind, setKind] = useState(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  const hoursOk = isWholeHours(hours);

  const stored = version?.pdf_path && !dropped ? { path: version.pdf_path, name: version.pdf_name } : null;
  // An older Memo was typed. Its text stays editable until a document replaces it.
  const typed = !!version?.body && !file;
  const contentOk = file ? fileStatus === "ready" : typed ? !!body.trim() : !!stored || pictures.items.length > 0;
  const dirty = subject !== (version?.subject ?? "") || body !== (version?.body ?? "") || hours !== String(memo.pinned_hours) || !!file || dropped || pictures.changed;

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (!subject.trim() || !contentOk || pictures.broken || !hoursOk || !kind) return;
    setBusy(true);
    try {
      await memoService.edit(memo.id, { kind, subject, body: typed ? body : "", pinnedHours: Number(hours), document: stored, file, pictures: pictures.items, employeeId: user?.id });
      await queryClient.invalidateQueries({ queryKey: ["memos"] });
      await queryClient.invalidateQueries({ queryKey: ["memoEdits", memo.id] });
      toast.success(kind === "new" ? "New version posted." : "Small fix saved.");
      onOpenChange(false);
    } catch (err) {
      toast.error(err.message || "The Memo could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onOpenChange={(next) => !busy && onOpenChange(next)}
      size="wide"
      layer="dialog"
      className="lg:h-[calc(100dvh-4rem)] lg:!max-h-none"
      bodyClassName="gap-0 p-0 lg:flex-row lg:overflow-hidden"
      badge={<Megaphone size={11} />}
      badgeClassName="bg-muted text-muted-foreground"
      dirty={!busy && dirty}
      discardWhat="edit"
      crumbs={["Memos", memo.number, "Edit"]}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      }
    >
      <div className="flex min-h-72 min-w-0 shrink-0 flex-col bg-muted lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {typed && (
          <div className="shrink-0 border-b border-border bg-card p-5">
            <FieldBox label="Memo text" required bare htmlFor="memo-edit-body">
              <Textarea id="memo-edit-body" rows={7} value={body} onChange={(e) => setBody(e.target.value)} aria-required="true" aria-invalid={tried && !body.trim()} disabled={busy} />
              {tried && !body.trim() && <p className="text-xs text-red-11">Write the Memo text.</p>}
            </FieldBox>
            <p className="mt-2 text-xs text-muted-foreground">
              A document you upload below replaces this text{stored ? " and the current file" : ""}.
            </p>
          </div>
        )}
        <MemoDocumentField
          file={file}
          stored={stored ? version : null}
          onPick={setFile}
          onRemove={() => (file ? setFile(null) : setDropped(true))}
          onPictures={pictures.add}
          onStatus={setFileStatus}
          required={!typed && pictures.items.length === 0}
          invalid={tried && !contentOk && !typed}
          disabled={busy}
        />
        <MemoPicturesField pictures={pictures} disabled={busy} />
      </div>
      <div className="shrink-0 space-y-5 border-border bg-card p-5 max-lg:order-first max-lg:border-b lg:w-80 lg:overflow-y-auto lg:border-l">
        <FieldBox label="Subject" required bare htmlFor="memo-edit-subject">
          <Input id="memo-edit-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} aria-required="true" aria-invalid={tried && !subject.trim()} disabled={busy} />
          {tried && !subject.trim() && <p className="text-xs text-red-11">Write a subject.</p>}
        </FieldBox>

        <FieldBox label="Pinned for (hours)" required bare htmlFor="memo-edit-hours">
          <Input id="memo-edit-hours" type="number" inputMode="numeric" min={MEMO_MIN_PINNED_HOURS} max={MEMO_MAX_PINNED_HOURS} step={1} value={hours} onChange={(e) => setHours(e.target.value)} aria-required="true" aria-invalid={tried && !hoursOk} disabled={busy} />
          <p className={`text-xs ${tried && !hoursOk ? "text-red-11" : "text-muted-foreground"}`}>
            Whole hours, from {MEMO_MIN_PINNED_HOURS} to {MEMO_MAX_PINNED_HOURS}.
          </p>
        </FieldBox>

        <fieldset className="space-y-2" aria-required="true">
          <legend className="mb-1.5 flex items-center gap-1 pl-1 text-label font-bold uppercase tracking-widest text-muted-foreground">
            Save as
            <RequiredMark />
          </legend>
          <div role="radiogroup" aria-label="Save as" className="space-y-2">
            {KINDS.map((k) => (
              <Button
                key={k.value}
                type="button"
                role="radio"
                aria-checked={kind === k.value}
                variant="outline"
                disabled={busy}
                onClick={() => setKind(k.value)}
                className={`h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-3 py-2.5 text-left ${kind === k.value ? "border-primary bg-muted/40" : ""}`}
              >
                <span className="text-sm font-semibold text-foreground">{k.label}</span>
                <span className="text-xs font-normal text-muted-foreground">{k.hint}</span>
              </Button>
            ))}
          </div>
          {tried && !kind && <p className="text-xs text-red-11">Pick Small fix or New version.</p>}
        </fieldset>
      </div>
    </ModalShell>
  );
}

/** Edit a posted Memo (#1586). Saving asks for "Small fix" or "New version". */
export default function EditMemoDialog({ memo, open, onOpenChange }) {
  if (!open || !memo?.version) return null;
  return <EditMemoForm key={`${memo.id}:${memo.current_version}`} memo={memo} onOpenChange={onOpenChange} />;
}
