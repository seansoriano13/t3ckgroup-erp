import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";

import { STATE } from "@/components/record/statePalette";
import { StateWord } from "@/components/record/StateMark";
import StepMark from "@/components/record/StepMark";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import Reveal from "./Reveal";

/** The steps that need the viewer, as one string so an effect can tell when the set changes. */
const needsKey = (steps) => steps.filter((step) => step.needsMe).map((step) => step.key).join("|");

function Step({ step, open, onToggle }) {
  const panelId = useId();
  // A step nobody will come to (`state: null`) has no word; one that says nothing is waiting.
  const { state = STATE.WAITING } = step;
  return (
    <li>
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="h-auto w-full min-w-0 justify-start gap-3 rounded-xl px-3 py-2 text-left font-normal whitespace-normal"
      >
        <StepMark state={state} />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-bold text-foreground">{step.title}</span>
          {step.summary && <span className="block truncate text-xs text-muted-foreground">{step.summary}</span>}
        </span>
        <StateWord state={state} word={step.stateWord} className="shrink-0 text-xs" />
        <ChevronRight
          size={16}
          aria-hidden="true"
          className={cn("shrink-0 text-muted-foreground transition-transform duration-200 ease-out-expo", open && "rotate-90")}
        />
      </Button>
      <Reveal open={open} id={panelId} className="space-y-4 px-3 pt-2 pb-3">
        {step.body}
        {step.moves}
      </Reveal>
    </li>
  );
}

/**
 * The shared "Your move" card, in a fixed order: the heading, what is next, a
 * signed count, the step list, and, inside each open step, its work and its
 * green button. Steps open in place like liner rows, several at once; a step
 * with `needsMe` opens on arrival. It sits in the right rail from the wide
 * breakpoint, and under the record below it.
 *
 * `status`: the one line saying what is next. `next`: an optional node under it
 * (a link to the next record waiting). `lead`: moves that belong to the record
 * itself rather than a step (Submit on a draft), drawn after the signed count.
 * `showCount`: false once the record ended without its signatures.
 * `steps`: `[{ key, title, summary, state: "done" | "current" | "waiting" | "ended" | null,
 * stateWord?, needsMe?, body, moves }]`; `body` is the step's work and `moves` its buttons
 * (green `APPROVE_CLASS` for the main one).
 */
export default function YourMoveCard({ status, next, lead, steps, className, focusOnly = false, showCount = true }) {
  const headingId = useId();
  const [openKeys, setOpenKeys] = useState(() => new Set(steps.filter((step) => step.needsMe).map((step) => step.key)));
  const needing = needsKey(steps);

  // When a step starts needing the viewer (the one before it was just signed), it opens too.
  const [seenNeeding, setSeenNeeding] = useState(needing);
  if (needing !== seenNeeding) {
    setSeenNeeding(needing);
    if (needing) setOpenKeys((prev) => new Set([...prev, ...needing.split("|")]));
  }

  const toggle = (key) =>
    setOpenKeys((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(key)) nextSet.delete(key);
      else nextSet.add(key);
      return nextSet;
    });

  // A step that takes more than one person says so in `signatures`, and counts each of them.
  const signed = steps.reduce((sum, step) => sum + (step.state === STATE.DONE ? (step.signatures?.needed ?? 1) : (step.signatures?.given ?? 0)), 0);
  const toSign = steps.reduce((sum, step) => sum + (step.signatures?.needed ?? 1), 0);

  // `focusOnly`: show just the step that needs the viewer (else the one that is Now) and keep the rest behind one link.
  const [showAll, setShowAll] = useState(false);
  const inFocus = (step) => step.needsMe || step.state === STATE.CURRENT;
  const focused = focusOnly && !showAll ? steps.filter(inFocus) : steps;
  const hidden = steps.length - focused.length;

  return (
    <section aria-labelledby={headingId} className={cn("shrink-0 overflow-hidden rounded-2xl border border-border bg-card", className)}>
      <div className="space-y-3 p-4">
        <h2 id={headingId} className="text-label font-bold uppercase tracking-wider text-muted-foreground">Your move</h2>
        <p className="text-[15px] font-bold leading-snug text-foreground">{status}</p>
        {next}
        {showCount && steps.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {signed} of {toSign} signed
          </p>
        )}
        {lead}
      </div>
      {steps.length > 0 && (
        <>
          {focused.length > 0 && (
            <ol className="border-t border-border p-1.5">
              {focused.map((step) => (
                <Step key={step.key} step={step} open={openKeys.has(step.key)} onToggle={() => toggle(step.key)} />
              ))}
            </ol>
          )}
          {focusOnly && (hidden > 0 || showAll) && (
            <div className="border-t border-border px-4 py-2">
              <Button
                type="button"
                variant="link"
                aria-expanded={showAll}
                onClick={() => setShowAll((value) => !value)}
                className="h-auto p-0 text-xs font-medium underline underline-offset-4"
              >
                {showAll ? "Show only my step" : `Show all ${steps.length} steps`}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
