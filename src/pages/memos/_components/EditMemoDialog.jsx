import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { FileText, X } from "lucide-react";
import ModalShell from "@/components/ui/ModalShell";
import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { memoService, MEMO_MAX_PINNED_HOURS, MEMO_MIN_PINNED_HOURS } from "@/services/memoService";

const PDF_MAX_BYTES = 25 * 1024 * 1024;
const isWholeHours = (value) => /^\d+$/.test(String(value).trim()) && Number(value) >= MEMO_MIN_PINNED_HOURS && Number(value) <= MEMO_MAX_PINNED_HOURS;

const KINDS = [
  { value: "small", label: "Small fix", hint: "Same Version. Nobody signs again, and the earlier text is kept in the edit record." },
  { value: "new", label: "New version", hint: "The next Version. Everyone in the audience signs it again, and it is pinned again from now." },
];

/** The form itself, mounted fresh for each Memo so it starts from that Memo's words. */
function EditMemoForm({ memo, onOpenChange }) {
  const queryClient = useQueryClient();
  const version = memo.version;
  const [subject, setSubject] = useState(version?.subject ?? "");
  const [body, setBody] = useState(version?.body ?? "");
  const [hours, setHours] = useState(String(memo.pinned_hours));
  const [pdf, setPdf] = useState(version?.pdf_url ? { url: version.pdf_url, name: version.pdf_name } : null);
  const [pdfFile, setPdfFile] = useState(null);
  const [kind, setKind] = useState(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  const hoursOk = isWholeHours(hours);

  const pickPdf = (files) => {
    const file = files[0];
    if (!file) return;
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return toast.error("The file must be a PDF.");
    if (file.size > PDF_MAX_BYTES) return toast.error("The PDF must be under 25 MB.");
    setPdfFile(file);
  };

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (!subject.trim() || !body.trim() || !hoursOk || !kind) return;
    setBusy(true);
    try {
      await memoService.edit(memo.id, { kind, subject, body, pinnedHours: Number(hours), pdf, pdfFile });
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

  const shownPdf = pdfFile ? { name: pdfFile.name } : pdf;

  return (
    <ModalShell
      open
      onOpenChange={(next) => !busy && onOpenChange(next)}
      size="compact"
      badge="M"
      crumbs={["Memos", memo.number, "Edit"]}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      }
    >
      <div className="space-y-4">
        <FieldBox label="Subject" required bare htmlFor="memo-edit-subject">
          <Input id="memo-edit-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} aria-required="true" aria-invalid={tried && !subject.trim()} disabled={busy} />
          {tried && !subject.trim() && <p className="text-xs text-red-11">Write a subject.</p>}
        </FieldBox>

        <FieldBox label="Memo text" required bare htmlFor="memo-edit-body">
          <Textarea id="memo-edit-body" rows={7} value={body} onChange={(e) => setBody(e.target.value)} aria-required="true" aria-invalid={tried && !body.trim()} disabled={busy} />
          {tried && !body.trim() && <p className="text-xs text-red-11">Write the Memo text.</p>}
        </FieldBox>

        <FieldBox label="Pinned for (hours)" required bare htmlFor="memo-edit-hours">
          <Input id="memo-edit-hours" type="number" inputMode="numeric" min={MEMO_MIN_PINNED_HOURS} max={MEMO_MAX_PINNED_HOURS} step={1} value={hours} onChange={(e) => setHours(e.target.value)} aria-required="true" aria-invalid={tried && !hoursOk} disabled={busy} />
          <p className={`text-xs ${tried && !hoursOk ? "text-red-11" : "text-muted-foreground"}`}>
            Whole hours, from {MEMO_MIN_PINNED_HOURS} to {MEMO_MAX_PINNED_HOURS}.
          </p>
        </FieldBox>

        <div className="space-y-1.5">
          <FieldBox label="PDF (optional)" />
          {shownPdf ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <FileText size={16} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{shownPdf.name || "Memo PDF"}</span>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove PDF" onClick={() => { setPdf(null); setPdfFile(null); }} disabled={busy}>
                <X size={14} />
              </Button>
            </div>
          ) : (
            <FileInput accept="application/pdf,.pdf" onFiles={pickPdf} disabled={busy} size="sm">
              Attach a PDF
            </FileInput>
          )}
        </div>

        <fieldset className="space-y-2" aria-required="true">
          <legend className="mb-1.5 flex items-center gap-1 pl-1 text-label font-bold uppercase tracking-widest text-muted-foreground">
            Save as
            <span className="text-red-11" aria-hidden="true">*</span>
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
