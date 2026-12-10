import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { FileText, X } from "lucide-react";
import ModalShell from "@/components/ui/ModalShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox } from "@/components/ui/FieldBox";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { memoService, MEMO_MAX_PINNED_HOURS, MEMO_MIN_PINNED_HOURS, MEMO_FALLBACK_PINNED_HOURS } from "@/services/memoService";

const PDF_MAX_BYTES = 25 * 1024 * 1024;

const isWholeHours = (value) => /^\d+$/.test(String(value).trim()) && Number(value) >= MEMO_MIN_PINNED_HOURS && Number(value) <= MEMO_MAX_PINNED_HOURS;

/**
 * Post a Memo (#1581): subject, text, audience and pinned hours are required (red asterisk); one PDF is optional.
 * Pinned hours start at the default from the Memo settings record.
 */
export default function NewMemoDialog({ open, onOpenChange, onPosted }) {
  const queryClient = useQueryClient();
  const departmentsQuery = useQuery({ queryKey: ["memoDepartments"], queryFn: () => memoService.departments(), enabled: open });
  const defaultQuery = useQuery({ queryKey: ["memoDefaultHours"], queryFn: () => memoService.getDefaultPinnedHours(), enabled: open });

  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [everyone, setEveryone] = useState(false);
  const [picked, setPicked] = useState([]);
  const [hoursInput, setHoursInput] = useState(null);
  const [pdf, setPdf] = useState(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  // Blank until the default arrives, so a quick post never sends a guess.
  const hours = hoursInput ?? (defaultQuery.data != null ? String(defaultQuery.data) : defaultQuery.isError ? String(MEMO_FALLBACK_PINNED_HOURS) : "");
  const audienceOk = everyone || picked.length > 0;
  const hoursOk = isWholeHours(hours);

  const reset = () => {
    setSubject("");
    setBody("");
    setEveryone(false);
    setPicked([]);
    setHoursInput(null);
    setPdf(null);
    setTried(false);
  };

  const pickPdf = (files) => {
    const file = files[0];
    if (!file) return;
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return toast.error("The file must be a PDF.");
    if (file.size > PDF_MAX_BYTES) return toast.error("The PDF must be under 25 MB.");
    setPdf(file);
  };

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (!subject.trim() || !body.trim() || !audienceOk || !hoursOk) return;
    setBusy(true);
    try {
      const id = await memoService.post({
        subject,
        body,
        audienceAll: everyone,
        departments: picked,
        pinnedHours: Number(hours),
        pdfFile: pdf,
      });
      await queryClient.invalidateQueries({ queryKey: ["memos"] });
      toast.success("Memo posted.");
      reset();
      onOpenChange(false);
      onPosted?.(id);
    } catch (err) {
      toast.error(err.message || "The Memo could not be posted.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      size="compact"
      badge="M"
      crumbs={["Memos", "New Memo"]}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Posting…" : "Post Memo"}
        </Button>
      }
    >
      <div className="space-y-4">
        <FieldBox label="Subject" required bare htmlFor="memo-subject">
          <Input
            id="memo-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={200}
            aria-required="true"
            aria-invalid={tried && !subject.trim()}
            autoFocus
            disabled={busy}
          />
          {tried && !subject.trim() && <p className="text-xs text-red-11">Write a subject.</p>}
        </FieldBox>

        <FieldBox label="Memo text" required bare htmlFor="memo-body">
          <Textarea
            id="memo-body"
            rows={7}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            aria-required="true"
            aria-invalid={tried && !body.trim()}
            disabled={busy}
          />
          {tried && !body.trim() && <p className="text-xs text-red-11">Write the Memo text.</p>}
        </FieldBox>

        <fieldset className="space-y-2" aria-required="true">
          <legend className="mb-1.5 flex items-center gap-1 pl-1 text-label font-bold uppercase tracking-widest text-muted-foreground">
            Who is it for
            <span className="text-red-11" aria-hidden="true">*</span>
          </legend>
          <FieldBox inline className="text-sm font-semibold normal-case tracking-normal">
            <Checkbox checked={everyone} onCheckedChange={setEveryone} disabled={busy} />
            <span>Everyone</span>
          </FieldBox>
          {!everyone && (
            <div className="grid gap-2 sm:grid-cols-2">
              {(departmentsQuery.data ?? []).map((name) => (
                <FieldBox key={name} inline className="text-sm normal-case tracking-normal">
                  <Checkbox
                    checked={picked.includes(name)}
                    onCheckedChange={(on) => setPicked((cur) => (on ? [...cur, name] : cur.filter((d) => d !== name)))}
                    disabled={busy}
                  />
                  <span>{name}</span>
                </FieldBox>
              ))}
            </div>
          )}
          {tried && !audienceOk && <p className="text-xs text-red-11">Pick Everyone or at least one department.</p>}
        </fieldset>

        <FieldBox label="Pinned for (hours)" required bare htmlFor="memo-hours">
          <Input
            id="memo-hours"
            type="number"
            inputMode="numeric"
            min={MEMO_MIN_PINNED_HOURS}
            max={MEMO_MAX_PINNED_HOURS}
            step={1}
            value={hours}
            onChange={(e) => setHoursInput(e.target.value)}
            aria-required="true"
            aria-invalid={tried && !hoursOk}
            disabled={busy}
          />
          <p className={`text-xs ${tried && !hoursOk ? "text-red-11" : "text-muted-foreground"}`}>
            Whole hours, from {MEMO_MIN_PINNED_HOURS} to {MEMO_MAX_PINNED_HOURS}. The banner stays up this long.
          </p>
        </FieldBox>

        <div className="space-y-1.5">
          <FieldBox label="PDF (optional)" />
          {pdf ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <FileText size={16} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{pdf.name}</span>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove PDF" onClick={() => setPdf(null)} disabled={busy}>
                <X size={14} />
              </Button>
            </div>
          ) : (
            <FileInput accept="application/pdf,.pdf" onFiles={pickPdf} disabled={busy} size="sm">
              Attach a PDF
            </FileInput>
          )}
        </div>
      </div>
    </ModalShell>
  );
}
