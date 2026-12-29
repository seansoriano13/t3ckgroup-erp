import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Paperclip } from "lucide-react";

import { Button } from "../ui/button";
import Dropdown from "../ui/Dropdown";
import { FieldBox } from "../ui/FieldBox";
import { FileInput } from "../ui/FileInput";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import WarningLine from "../ui/WarningLine";
import { cn } from "@/lib/utils";
import { useAuth } from "../../context/AuthContext";
import { useEmployees } from "../../hooks/useEmployees";
import { costingMatrixService } from "../../services/costingMatrixService";
import { figureAmount, isDecided, isSent, mayChange, movedSince, suggestionsFor, totalPreview } from "../../utils/suggestNumber";
import { pesos, refusalMessage } from "./gridFormat";

// The types the private bucket takes.
const ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,.doc,.docx,.xls,.xlsx,.csv";
const POPOVER = "w-72 rounded-xl border border-border bg-muted shadow-lg popover-enter";
// The popover itself clips, so what is inside it scrolls.
const SCROLL = "min-h-0 overflow-y-auto text-left font-sans";
/** What was typed as a number, commas and all: null while it isn't one, zero or more. */
const typedAmount = (text) => {
  const n = Number(text.replace(/,/g, ""));
  return text.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : null;
};
const when = (at) => new Date(at).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

/** Runs one write from a popover: a refusal stays in the popover, a success refreshes the sheet. */
function useWrite(writes) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (work, done) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      done?.();
      await writes.refresh();
    } catch (err) {
      setError(refusalMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const Refusal = ({ text }) =>
  text ? (
    <p role="alert" className="text-xs text-destructive">
      {text}
    </p>
  ) : null;

/** The form behind "Suggest": a number, why, and a file if there is one. */
function SuggestForm({ figure, name, writes, close }) {
  const { user } = useAuth();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState(null);
  const { busy, error, run } = useWrite(writes);
  const number = typedAmount(amount);
  const wrong = amount.trim() !== "" && number === null;
  const ready = number !== null && reason.trim() !== "";
  const send = (event) => {
    event.preventDefault();
    if (ready) run(() => costingMatrixService.suggestNumber(figure, { amount: number, reason, file }, user?.id), close);
  };
  return (
    <form onSubmit={send} className={cn(SCROLL, "space-y-3 p-3")}>
      <p className="text-sm font-semibold text-foreground">Suggest a number for {name}</p>
      <FieldBox label="Number" required bare>
        <Input type="text" inputMode="decimal" autoFocus aria-required aria-invalid={wrong || undefined} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-9 rounded-lg bg-card px-3 text-right text-sm tabular-nums" />
      </FieldBox>
      {wrong && <Refusal text="Type a number, zero or more." />}
      <FieldBox label="Why" required bare>
        <Textarea aria-required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-[64px] rounded-lg bg-card px-3 py-2 text-sm md:text-sm" />
      </FieldBox>
      <div className="flex min-w-0 items-center gap-2">
        <FileInput accept={ACCEPT} size="sm" onFiles={([picked]) => setFile(picked)}>
          <Paperclip aria-hidden="true" />
          {file ? "Change file" : "Add a file"}
        </FileInput>
        {file && <span className="min-w-0 truncate text-xs text-muted-foreground">{file.name}</span>}
      </div>
      <p className="text-xs text-muted-foreground">Nothing changes until it is accepted.</p>
      <Button type="submit" size="sm" className="w-full" disabled={busy || !ready}>
        Send suggestion
      </Button>
      <Refusal text={error} />
    </form>
  );
}

function FileLink({ suggestion }) {
  const { data: url } = useQuery({
    queryKey: ["costing", "suggestionFile", suggestion.file_path],
    queryFn: () => costingMatrixService.suggestionFileUrl(suggestion),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return (
    <Button type="button" variant="link" size="sm" className="h-auto max-w-full justify-start gap-1 p-0 text-xs" disabled={!url} onClick={() => window.open(url, "_blank", "noopener,noreferrer")}>
      <Paperclip aria-hidden="true" />
      <span className="truncate">{suggestion.file_name}</span>
    </Button>
  );
}

/** One open suggestion: who, both numbers, what the total would become, and for the owner Use it / Keep mine. */
function Suggestion({ suggestion, matrix, figure, canAnswer, writes, by }) {
  const { busy, error, run } = useWrite(writes);
  const own = { table: suggestion.table_name, rowId: suggestion.row_id, column: suggestion.column_name };
  const now = figureAmount(matrix, own);
  const total = totalPreview(matrix, figure.table === own.table ? own : figure, suggestion.amount);
  return (
    <li className="space-y-1.5 p-3" data-testid="suggestion">
      <p className="text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">{by}</span> · {when(suggestion.suggested_at)}
      </p>
      <dl className="grid grid-cols-2 gap-x-3 text-sm tabular-nums">
        <div>
          <dt className="text-xs text-muted-foreground">Suggested</dt>
          <dd className="font-semibold">{pesos(suggestion.amount)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Now</dt>
          <dd>{pesos(now)}</dd>
        </div>
      </dl>
      {total && (
        <p className="text-xs tabular-nums text-muted-foreground" data-testid="suggestion-total">
          {total.label} would be <span className="font-semibold text-foreground">{pesos(total.then)}</span>
          {total.now !== null && <span className="whitespace-nowrap"> (now {pesos(total.now)})</span>}
        </p>
      )}
      <p className="whitespace-pre-line break-words text-sm">{suggestion.reason}</p>
      {suggestion.file_path && <FileLink suggestion={suggestion} />}
      {movedSince(matrix, suggestion) && (
        <WarningLine>The figure changed since this was suggested. It was {pesos(suggestion.was)}.</WarningLine>
      )}
      {canAnswer && (
        <div className="flex gap-2 pt-1">
          <Button type="button" size="sm" variant="outline" className="flex-1 font-semibold" disabled={busy} onClick={() => run(() => costingMatrixService.useSuggestion(suggestion.id, now))}>
            Use it
          </Button>
          <Button type="button" size="sm" variant="ghost" className="flex-1" disabled={busy} onClick={() => run(() => costingMatrixService.keepSuggestion(suggestion.id))}>
            Keep mine
          </Button>
        </div>
      )}
      <Refusal text={error} />
    </li>
  );
}

function OpenList({ list, ...rest }) {
  const { data: employees = [] } = useEmployees();
  return (
    <ul className={cn(SCROLL, "divide-y divide-border")}>
      {list.map((suggestion) => (
        <Suggestion key={suggestion.id} suggestion={suggestion} by={employees.find((e) => e.id === suggestion.suggested_by)?.name ?? "Someone"} {...rest} />
      ))}
    </ul>
  );
}

function Opener({ label, ariaLabel, strong, children }) {
  return (
    <Dropdown
      usePortal
      matchTriggerWidth={false}
      popoverClassName={POPOVER}
      trigger={({ isOpen }) => (
        <Button
          type="button"
          variant="link"
          size="sm"
          aria-expanded={isOpen}
          aria-label={ariaLabel}
          className={strong ? "h-auto px-0 py-1 text-xs font-semibold text-amber-12" : "h-auto px-0 py-1 text-xs font-normal text-muted-foreground"}
        >
          {label}
        </Button>
      )}
    >
      {children}
    </Dropdown>
  );
}

/**
 * A figure's box with what goes under it (#1993): the open suggestions on it, and "Suggest" for someone who
 * may not change it. `figure` is `{ table, rowId, column }`, and `name` says which figure for screen readers.
 * With no `figure` (a row not made yet) it is the box alone. The shape around the box never changes, so it
 * keeps its focus. `align` is the box's own.
 */
export default function Suggestable({ matrix, figure, name, writes, align, className, children }) {
  const list = figure ? suggestionsFor(matrix, figure) : [];
  const owner = Boolean(figure) && mayChange(matrix, figure);
  const canSuggest = Boolean(figure) && isSent(matrix, figure) && !owner && !isDecided(matrix);
  return (
    <div className={className}>
      {children}
      {(list.length > 0 || canSuggest) && (
        // Under the figure, on the same side as it: a read-only one stands left below a laptop's width (GridCell).
        <div className={cn("flex flex-wrap items-center gap-x-3", !owner && "-mt-1.5", align === "right" && (owner ? "justify-end" : "lg:justify-end"))} data-testid="suggest-number">
          {list.length > 0 && (
            <Opener strong label={`${list.length} suggested`} ariaLabel={`${list.length} suggested for ${name}`}>
              <OpenList list={list} matrix={matrix} figure={figure} canAnswer={owner && !isDecided(matrix)} writes={writes} />
            </Opener>
          )}
          {canSuggest && (
            <Opener label="Suggest" ariaLabel={`Suggest a number for ${name}`}>
              {({ close }) => <SuggestForm figure={figure} name={name} writes={writes} close={close} />}
            </Opener>
          )}
        </div>
      )}
    </div>
  );
}
