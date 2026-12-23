import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { useElementWidth } from "../dial/useElementWidth";
import { levelSentence, levelsInWords, personSentence, zoomLevels, zoomModel, zoomStart } from "./zoomModel";
import ZoomNarrow, { ZoomButtons } from "./ZoomNarrow";
import ZoomWide from "./ZoomWide";

/** The least width, in pixels, that shows the four levels side by side with their names and amounts. */
const WIDE = 640;
/** The least width that keeps `children` beside the sentence. Under it they go below, so the sentence is not squeezed. */
const BESIDE = 800;

/**
 * How one SOR's contract becomes one person's commission, in four levels: the contract, the pool, the
 * department, the person. `view` is what commission_sor_view sent, so it can show nothing this viewer may
 * not see. Side by side where there is room, one level at a time where there is not: its own width
 * decides, not the device. It starts on the viewer, or on `employeeId` on someone else's page.
 * `children` go under it, beside the sentence where there is room.
 */
export default function CommissionZoom({ view, viewerId, employeeId = null, children }) {
  const model = useMemo(() => zoomModel(view, viewerId), [view, viewerId]);
  const start = useMemo(() => model && zoomStart(model, employeeId), [model, employeeId]);
  const [picked, setPicked] = useState({ id: null, step: null });
  const [ref, width] = useElementWidth();

  if (!start) return <p className="text-sm text-muted-foreground">{model ? "No Commission Department has a share yet." : "There is no Commission Rate for this SOR's date yet, so there is nothing to show."}</p>;

  // A refresh can take a piece away.
  const id = model.departments.some((d) => d.pieces.some((p) => p.id === picked.id)) ? picked.id : start.id;
  const step = picked.step ?? start.step;
  const levels = zoomLevels(model, id);
  const wide = width >= WIDE;
  const beside = width >= BESIDE;
  const [sentence, note] = wide ? personSentence(model, id) : levelSentence(model, id, step);
  const setStep = (to) => setPicked((now) => ({ ...now, step: to }));
  const follow = (to) => setPicked((now) => ({ ...now, id: to }));

  return (
    <section ref={ref} aria-label="How the commission is worked out" className="relative min-w-0 whitespace-normal">
      {wide ? <ZoomWide levels={levels} width={width} onFollow={follow} /> : <ZoomNarrow levels={levels} step={step} onStep={setStep} onFollow={follow} />}
      <div className={cn(wide && "mt-4", beside && "flex items-end justify-between gap-10")}>
        <div aria-live="polite" className={cn("min-w-0", wide ? "text-xl leading-snug" : "mt-2.5 min-h-[4.75rem] text-base leading-tight")}>
          <p className="font-bold tracking-tight text-balance text-foreground">{sentence}</p>
          <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{note}</p>
        </div>
        {!wide && <ZoomButtons step={step} onStep={setStep} />}
        {children && <div className={beside ? "w-[30rem] shrink-0" : "mt-4"}>{children}</div>}
      </div>
      <div className="sr-only">
        <h4>The commission in words</h4>
        <ol>
          {levelsInWords(levels).map((level) => (
            <li key={level.key}>
              {level.title}
              <ul>{level.items.map((item) => <li key={item.id}>{item.text}</li>)}</ul>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
