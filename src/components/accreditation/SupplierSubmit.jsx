import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const goTo = (id) =>
  document.getElementById(id)?.scrollIntoView({
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start",
  });

const JUMP = "h-auto p-0 text-left text-[13px] whitespace-normal underline";

/**
 * The papers a notice is about, each jumping to its own row. No link: the address holds the private token.
 * A narrow screen gets one jump, to the first: the rows carry their own marks, and a list would cover them.
 */
const PaperList = ({ papers }) => (
  <>
    <ul className="mt-1.5 max-h-52 space-y-1 overflow-y-auto max-lg:hidden">
      {papers.map((p) => (
        <li key={p.id}>
          <Button type="button" variant="link" className={JUMP} onClick={() => goTo(p.id)}>
            {p.label}
          </Button>
        </li>
      ))}
    </ul>
    <Button type="button" variant="link" className={cn(JUMP, "min-h-9 lg:hidden")} onClick={() => goTo(papers[0].id)}>
      {papers.length > 1 ? `Go to the first of ${papers.length}` : "Go to it"}
    </Button>
  </>
);

/**
 * How far along the papers are, what still stands in the way, and the one button that sends it all.
 * Beside the form on a wide screen; held at the bottom of a narrow one.
 */
export default function SupplierSubmit({ groups, count, countWord, problem, missing, undated, label, pending, onSubmit }) {
  return (
    <aside className="z-10 flex flex-col gap-4 border-border max-lg:gap-3 bg-background max-lg:sticky max-lg:bottom-0 max-lg:-mx-4 max-lg:border-t max-lg:px-4 max-lg:py-3 max-lg:shadow-[0_-8px_20px_-12px_rgb(0_0_0/0.25)] sm:max-lg:-mx-8 sm:max-lg:px-8 lg:sticky lg:top-6 lg:self-start lg:border lg:p-5">
      {count.total > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-foreground tabular-nums">{`${count.done} of ${count.total} ${countWord}`}</p>
          <div aria-hidden className="flex gap-1">
            {Array.from({ length: count.total }, (_, i) => (
              <span key={i} className={cn("h-1.5 flex-1 transition-colors duration-200", i < count.done ? "bg-green-9" : "bg-mauve-5")} />
            ))}
          </div>
        </div>
      )}
      {groups.length > 1 && (
        <ul className="divide-y divide-border border-y border-border max-lg:hidden">
          {groups.map((g) => (
            <li key={g.id}>
              <Button type="button" variant="ghost" className="h-10 w-full justify-between rounded-none px-1 text-[13px]" onClick={() => goTo(g.id)}>
                {g.short}
                {g.done === g.total ? (
                  <Check aria-label="All added" className="text-green-11" strokeWidth={2.75} />
                ) : (
                  <span className="text-muted-foreground tabular-nums">{`${g.done}/${g.total}`}</span>
                )}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {(problem || undated.length > 0) && (
        <div className="space-y-3">
          {problem && (
            <div role="alert" className="border border-red-7 bg-red-2 p-3 text-[13px] text-foreground max-lg:py-2">
              <p className="font-bold">{problem}</p>
              {missing.length > 0 && <PaperList papers={missing} />}
            </div>
          )}
          {undated.length > 0 && (
            <div role="status" className={cn("border border-amber-7 bg-amber-2 p-3 text-[13px] text-foreground max-lg:py-2", problem && "max-lg:hidden")}>
              <p className="font-bold">No expiry date on these papers. You can still send, but please check them.</p>
              <PaperList papers={undated} />
            </div>
          )}
        </div>
      )}
      <Button
        type="button"
        className="h-12 w-full rounded-none font-brand text-sm font-normal tracking-wider uppercase shadow-[inset_0_-7px_7px_rgb(0_0_0/0.22)]"
        disabled={pending}
        onClick={onSubmit}
      >
        {pending ? "Sending…" : label}
      </Button>
    </aside>
  );
}
