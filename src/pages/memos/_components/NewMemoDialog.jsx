import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Megaphone } from "lucide-react";
import ModalShell from "@/components/ui/ModalShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox } from "@/components/ui/FieldBox";
import { RequiredMark } from "@/components/ui/RequiredMark";
import { Input } from "@/components/ui/input";
import { memoService, isWholeHours, MEMO_MAX_PINNED_HOURS, MEMO_MIN_PINNED_HOURS, MEMO_FALLBACK_PINNED_HOURS } from "@/services/memoService";
import { useAuth } from "@/context/AuthContext";
import MemoDocumentField from "./MemoDocumentField";
import MemoPicturesField from "./MemoPicturesField";
import { useMemoPictures } from "./useMemoPictures";

/**
 * Post a Memo (#1581): the document (Word or PDF, shown as it will be read), pictures or both, then the
 * subject, audience and pinned hours, all required.
 * Pinned hours start at the default from the Memo settings record.
 */
export default function NewMemoDialog({ open, onOpenChange, onPosted }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const departmentsQuery = useQuery({ queryKey: ["memoDepartments"], queryFn: () => memoService.departments(), enabled: open });
  const defaultQuery = useQuery({ queryKey: ["memoDefaultHours"], queryFn: () => memoService.getDefaultPinnedHours(), enabled: open });

  const [subject, setSubject] = useState("");
  const [everyone, setEveryone] = useState(false);
  const [picked, setPicked] = useState([]);
  const [hoursInput, setHoursInput] = useState(null);
  const [file, setFile] = useState(null);
  const [fileStatus, setFileStatus] = useState("loading");
  const pictures = useMemoPictures();
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  // Blank until the default arrives, so a quick post never sends a guess.
  const hours = hoursInput ?? (defaultQuery.data != null ? String(defaultQuery.data) : defaultQuery.isError ? String(MEMO_FALLBACK_PINNED_HOURS) : "");
  const audienceOk = everyone || picked.length > 0;
  const hoursOk = isWholeHours(hours);
  const hasPictures = pictures.items.length > 0;
  const contentOk = file ? fileStatus === "ready" : hasPictures;

  const reset = () => {
    setSubject("");
    setEveryone(false);
    setPicked([]);
    setHoursInput(null);
    setFile(null);
    pictures.reset();
    setTried(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (!contentOk || pictures.broken || !subject.trim() || !audienceOk || !hoursOk) return;
    setBusy(true);
    try {
      const id = await memoService.post({
        subject,
        body: "",
        audienceAll: everyone,
        departments: picked,
        pinnedHours: Number(hours),
        file,
        pictures: pictures.items,
        employeeId: user?.id,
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
      size="wide"
      layer="dialog"
      className="lg:h-[calc(100dvh-4rem)] lg:!max-h-none"
      bodyClassName="gap-0 p-0 lg:flex-row lg:overflow-hidden"
      badge={<Megaphone size={11} />}
      badgeClassName="bg-muted text-muted-foreground"
      dirty={!busy && (!!file || hasPictures || !!subject.trim())}
      discardWhat="Memo"
      crumbs={["Memos", "New Memo"]}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy || (!!file && fileStatus !== "ready")}>
          {busy ? "Posting…" : "Post Memo"}
        </Button>
      }
    >
      <div className="flex min-h-72 min-w-0 shrink-0 flex-col bg-muted lg:min-h-0 lg:flex-1">
        <MemoDocumentField
          file={file}
          onPick={setFile}
          onRemove={() => setFile(null)}
          onPictures={pictures.add}
          onStatus={setFileStatus}
          required={!hasPictures}
          invalid={tried && !file && !hasPictures}
          disabled={busy}
        />
        <MemoPicturesField pictures={pictures} disabled={busy} />
      </div>
      <div className="shrink-0 space-y-5 border-border bg-card p-5 max-lg:order-first max-lg:border-b lg:w-80 lg:overflow-y-auto lg:border-l">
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

        <fieldset className="space-y-2" aria-required="true">
          <legend className="mb-1.5 flex items-center gap-1 pl-1 text-label font-bold uppercase tracking-widest text-muted-foreground">
            Who is it for
            <RequiredMark />
          </legend>
          <FieldBox inline className="text-sm font-semibold normal-case tracking-normal">
            <Checkbox checked={everyone} onCheckedChange={setEveryone} disabled={busy} />
            <span>Everyone</span>
          </FieldBox>
          {!everyone && (
            <div className="grid gap-2 sm:max-lg:grid-cols-2">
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
      </div>
    </ModalShell>
  );
}
