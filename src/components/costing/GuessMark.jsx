import { useState } from "react";

import { Button } from "../ui/button";
import Dropdown from "../ui/Dropdown";
import { Input } from "../ui/input";
import { costingMatrixService } from "../../services/costingMatrixService";
import { refusalMessage } from "./gridFormat";

const HINT = "Looks like a round guess";

/** What the "~" opens: the hint, and for whoever may change the figure, an optional source and "It's right". */
function Answer({ mark, writes, close }) {
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const confirm = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await costingMatrixService.confirmGuess(mark, source);
      close();
      await writes.refresh();
    } catch (err) {
      setError(refusalMessage(err));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={confirm} className="space-y-2 p-2 text-left font-sans">
      <p className="text-sm font-semibold text-foreground">{HINT}</p>
      {mark.canConfirm ? (
        <>
          <Input
            aria-label="Source (optional)"
            placeholder="Source (optional)"
            maxLength={200}
            value={source}
            onChange={(event) => setSource(event.target.value)}
            className="h-9 rounded-lg bg-card px-3 text-sm"
          />
          <Button type="submit" size="sm" className="w-full" disabled={busy}>
            It&apos;s right
          </Button>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">Whoever may change this figure can say it is right.</p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/** The small "~" (#1992). `name` says whose figure it is, for screen readers. */
export function GuessMark({ mark, name, writes }) {
  if (!mark) return null;
  return (
    <Dropdown
      usePortal
      matchTriggerWidth={false}
      className="shrink-0"
      popoverClassName="w-60 rounded-xl border border-border bg-muted shadow-lg popover-enter"
      trigger={({ isOpen }) => (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-expanded={isOpen}
          aria-label={`${HINT}: ${name}`}
          title={HINT}
          className="mt-1.5 text-base font-bold text-amber-11 hover:text-amber-12"
          data-testid="guess-mark"
        >
          ~
        </Button>
      )}
    >
      {({ close }) => <Answer mark={mark} writes={writes} close={close} />}
    </Dropdown>
  );
}

/** A figure's box with its "~" in front. The shape stays the same with and without one, so a box keeps its focus. */
export default function Guessed({ mark, name, writes, className, children }) {
  return (
    <div className={`flex items-start gap-0.5 ${className ?? ""}`}>
      <GuessMark mark={mark} name={name} writes={writes} />
      <div className="w-full min-w-0 flex-1">{children}</div>
    </div>
  );
}
