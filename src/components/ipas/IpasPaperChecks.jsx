import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, TriangleAlert } from "lucide-react";
import toast from "react-hot-toast";

import { ipasKey } from "@/components/ipas/ipasKeys";
import InlineError from "@/components/record/InlineError";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import QueryError from "@/components/ui/QueryError";
import SectionHeader from "@/components/ui/SectionHeader";
import { SelectField } from "@/components/ui/SelectField";
import { PAPER_CHECK_CORRECT_BY_LABELS, PAPER_CHECK_MAX_TRIES, paperCheckLink, paperFactLabel } from "@/constants/paperCheck";
import { formatManilaDate } from "@/lib/manilaDate";
import { cn } from "@/lib/utils";
import { ipasPaperCheckService as service } from "@/services/ipasPaperCheckService";
import { ipasErrorMessage } from "@/utils/ipas";
import { paperFactChoices } from "@/utils/paperCheck";

const CORRECT_BY_OPTIONS = [
  { value: "", label: "Not decided" },
  ...Object.entries(PAPER_CHECK_CORRECT_BY_LABELS).map(([value, label]) => ({ value, label })),
];

const isExpired = (check) => check.state === "sent" && new Date(check.expires_at).getTime() <= Date.now();

/** One sentence on where a check stands. */
function standing(check) {
  const different = Object.values(check.answers).filter((a) => a.result === "different").length;
  const answered = check.tries_used > 0;
  const result = different === 0 ? "everything matches" : `${different} different`;
  if (check.state === "cancelled") return answered ? `Link cancelled. The supplier's last answer: ${result}.` : "Link cancelled before the supplier answered.";
  if (check.state === "answered") return `The supplier answered on ${formatManilaDate(check.answered_at)}: ${result}.`;
  if (isExpired(check)) return answered ? `Link expired. The supplier's last answer: ${result}.` : "Link expired before the supplier answered.";
  const ends = `The link works until ${formatManilaDate(check.expires_at)}.`;
  if (!answered) return `Waiting for the supplier. ${ends}`;
  const left = PAPER_CHECK_MAX_TRIES - check.tries_used;
  return `The supplier answered: ${result}. They can still send ${left} more ${left === 1 ? "time" : "times"}. ${ends}`;
}

/**
 * The supplier's paper check (#2007), beside Documents: Purchasing picks facts and types our value,
 * sends the supplier a link, then reads both side by side and says who corrects what. The database
 * decides who may; this only offers.
 */
export default function IpasPaperChecks({ ipas, canChange = false }) {
  const queryClient = useQueryClient();
  const queryKey = ["ipas-paper-checks", ipas.id];
  const [picking, setPicking] = useState(false);
  const [link, setLink] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const { data: checks = [], error, refetch } = useQuery({ queryKey, queryFn: () => service.list(ipas.id), staleTime: 0 });

  const changed = () => {
    queryClient.invalidateQueries({ queryKey });
    // The history line.
    queryClient.invalidateQueries({ queryKey: ipasKey(ipas.id) });
  };
  const cancel = useMutation({
    mutationFn: (checkId) => service.cancel(checkId),
    onSuccess: () => {
      setLink(null);
      changed();
    },
  });

  const writable = canChange && ipas.state === "open";
  const [latest, ...earlier] = checks;
  const open = latest?.state === "sent" && !isExpired(latest);
  const answeredEarlier = earlier.filter((check) => check.tries_used > 0);
  if (!error && !latest && !writable) return null;

  return (
    <div className="space-y-3" data-testid="ipas-paper-checks">
      <SectionHeader title="Supplier's paper check" className="border-b-0 pb-0" />
      {error && <QueryError title="The paper check couldn't be loaded." onRetry={refetch} />}

      {!error && !latest && !picking && (
        <p className="max-w-prose text-sm text-muted-foreground">
          Before anything ships, the supplier types what their papers say. They see only Matches or Different, never our values or prices.
        </p>
      )}

      {link && open && <NewLink token={link} />}

      {latest && !picking && <CheckResult check={latest} writable={writable} onSaved={changed} />}

      {writable && !picking && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={latest ? "outline" : "default"} onClick={() => setPicking(true)}>
            {latest ? "Ask the supplier again" : "Ask the supplier to check the papers"}
          </Button>
          {open && (
            <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => setCancelling(true)}>
              Cancel the link
            </Button>
          )}
        </div>
      )}
      {cancel.error && <InlineError message={ipasErrorMessage(cancel.error)} />}

      {picking && writable && (
        <PickForm
          ipas={ipas}
          last={latest}
          replaces={open}
          onCancel={() => setPicking(false)}
          onMade={(token) => {
            setPicking(false);
            setLink(token);
            changed();
          }}
        />
      )}

      {answeredEarlier.length > 0 && !picking && (
        <div className="space-y-3">
          <Button size="sm" variant="link" className="px-0" aria-expanded={showEarlier} onClick={() => setShowEarlier((v) => !v)}>
            {showEarlier ? "Hide earlier checks" : `Show earlier checks (${answeredEarlier.length})`}
          </Button>
          {showEarlier && answeredEarlier.map((check) => <CheckResult key={check.id} check={check} />)}
        </div>
      )}

      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        tone="destructive"
        title="Cancel the supplier's link?"
        description="The supplier can no longer open it. Answers already sent stay here."
        confirmLabel="Cancel the link"
        cancelLabel="Keep it"
        onConfirm={() => cancel.mutate(latest.id)}
      />
    </div>
  );
}

function NewLink({ token }) {
  const url = paperCheckLink(token);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy the link");
    }
  };
  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3">
      <p className="text-sm font-medium text-foreground">Send this link to the supplier. Copy it now: it can&apos;t be shown again.</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input readOnly value={url} aria-label="Supplier's link" containerClassName="min-w-0 flex-1" onFocus={(e) => e.target.select()} />
        <Button type="button" className="h-10 shrink-0 gap-1.5" onClick={copy}>
          <Copy size={14} aria-hidden="true" />
          Copy link
        </Button>
      </div>
    </div>
  );
}

function PickForm({ ipas, last, replaces, onCancel, onMade }) {
  // Asking again starts from what was asked last; the first time, from what the IPAS knows.
  const [rows, setRows] = useState(() => {
    const before = new Map((last?.facts ?? []).map((f) => [f.key, f.expected]));
    return paperFactChoices(ipas).map((fact) => ({
      ...fact,
      value: before.get(fact.key) ?? fact.value,
      ticked: last ? before.has(fact.key) : fact.value !== "",
    }));
  });
  const make = useMutation({
    mutationFn: () => service.create(ipas.id, rows.filter((r) => r.ticked).map((r) => ({ key: r.key, expected: r.value.trim() }))),
    onSuccess: (made) => onMade(made.token),
  });
  const set = (key, patch) => setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const picked = rows.filter((r) => r.ticked);
  const ready = picked.length > 0 && picked.every((r) => r.value.trim());

  return (
    <form
      aria-label="Ask the supplier to check the papers"
      className="space-y-3 rounded-xl border border-border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) make.mutate();
      }}
    >
      <p className="text-xs text-muted-foreground">Tick what to ask and check our value. The supplier never sees it.</p>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.key} className="grid gap-2 py-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:items-center">
            <FieldBox label={row.label} htmlFor={`ask-${row.key}`} inline>
              <Checkbox id={`ask-${row.key}`} checked={row.ticked} onCheckedChange={(ticked) => set(row.key, { ticked: ticked === true })} />
              <span className="min-w-0 text-sm text-foreground">
                {row.label}
                {row.hint && <span className="block truncate text-xs text-muted-foreground">{row.hint}</span>}
              </span>
            </FieldBox>
            {row.ticked && (
              <Input
                aria-label={`Our value: ${row.label}`}
                placeholder="Our value"
                maxLength={500}
                value={row.value}
                onChange={(e) => set(row.key, { value: e.target.value })}
              />
            )}
          </li>
        ))}
      </ul>
      {replaces && <p className="text-xs text-muted-foreground">Making a new link stops the one you sent before.</p>}
      {make.error && <InlineError message={ipasErrorMessage(make.error)} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!ready || make.isPending}>
          {make.isPending ? "Making…" : "Make the link"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={make.isPending} onClick={onCancel}>
          Cancel
        </Button>
        {!ready && <span className="text-xs text-muted-foreground">Tick at least one and type our value for each.</span>}
      </div>
    </form>
  );
}

function CheckResult({ check, writable = false, onSaved }) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground">{standing(check)}</p>
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {check.facts.map((fact) => {
          const answer = check.answers[fact.key];
          const different = answer?.result === "different";
          return (
            <li key={fact.key} className="space-y-2 px-3 py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-sm font-semibold text-foreground">{paperFactLabel(fact.key)}</span>
                {answer && (
                  <span className={cn("flex items-center gap-1 text-xs font-semibold", different ? "text-red-11" : "text-green-12")}>
                    {different ? <TriangleAlert size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
                    {different ? "Different" : "Matches"}
                  </span>
                )}
              </div>
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                <Value term="Ours" value={fact.expected} />
                {answer && <Value term="Supplier's" value={answer.their_value} />}
              </dl>
              {different &&
                (writable ? (
                  <Correction key={`${answer.id}:${answer.correct_by}:${answer.note}`} answer={answer} label={paperFactLabel(fact.key)} onSaved={onSaved} />
                ) : (
                  (answer.correct_by || answer.note) && (
                    <p className="text-xs break-words text-muted-foreground">
                      {[PAPER_CHECK_CORRECT_BY_LABELS[answer.correct_by], answer.note].filter(Boolean).join(". ")}
                    </p>
                  )
                ))}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const Value = ({ term, value }) => (
  <div className="flex min-w-0 gap-2">
    <dt className="w-20 shrink-0 text-muted-foreground">{term}</dt>
    <dd className="min-w-0 break-words whitespace-pre-wrap text-foreground">{value}</dd>
  </div>
);

function Correction({ answer, label, onSaved }) {
  const [correctBy, setCorrectBy] = useState(answer.correct_by ?? "");
  const [note, setNote] = useState(answer.note ?? "");
  const save = useMutation({ mutationFn: () => service.setCorrection(answer.id, correctBy, note.trim()), onSuccess: onSaved });
  const dirty = correctBy !== (answer.correct_by ?? "") || note.trim() !== (answer.note ?? "");
  return (
    <div className="space-y-1">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="sm:w-52">
          <SelectField aria-label={`Who corrects: ${label}`} className="w-full" options={CORRECT_BY_OPTIONS} value={correctBy} onChange={setCorrectBy} />
        </div>
        <Input aria-label={`Note: ${label}`} placeholder="Note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} containerClassName="min-w-0 flex-1" />
        {dirty && (
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
      {save.error && <InlineError message={ipasErrorMessage(save.error)} />}
    </div>
  );
}
