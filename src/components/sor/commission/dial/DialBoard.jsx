import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "../../../ui/button";
import { formatPercent } from "../commissionView";
import { Swatch } from "../parts";
import CommissionDial from "./CommissionDial";
import { BALANCED_START, isOnRight, layoutDial, leaderPath, midAngle } from "./dialGeometry";
import { allParts, dialSentence, figureOf, partColor } from "./dialModel";
import { useElementWidth } from "./useElementWidth";

const SVG = "http://www.w3.org/2000/svg";

/** How the board fits its width: figures on both sides of the dial, under it in two columns, or in one. */
function fit(width) {
  if (width >= 1040) return { layout: "wide", size: Math.round(Math.min(580, width - 2 * 280 - 36)), start: BALANCED_START };
  if (width >= 640) return { layout: "two", size: Math.round(Math.min(500, width - 160)), start: BALANCED_START };
  return { layout: "one", size: Math.min(420, width), start: 0 };
}

function PartRow({ part, card, focus, onFocus, children }) {
  const on = focus?.type === "part" ? focus.id === part.id : focus?.type === "department" && focus.key === part.department.key;
  const ofPool = `${formatPercent(part.percentOfPool)} of the pool`;
  const point = () => onFocus({ type: "part", id: part.id });
  return (
    <li
      data-part={part.id}
      onPointerEnter={(event) => event.pointerType !== "touch" && point()}
      onPointerLeave={(event) => event.pointerType !== "touch" && onFocus(null)}
      onFocus={point}
      onBlur={() => onFocus(null)}
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-1.5 py-[3px] transition-colors max-sm:py-1.5",
        card && "rounded-xl border border-border bg-card px-3 py-2",
        on && "bg-muted",
      )}
    >
      <Swatch className="rounded-[2px]" color={part.fund ? `repeating-linear-gradient(135deg, ${part.department.color} 0 1.6px, transparent 1.6px 3.2px)` : partColor(part)} />
      <span className={cn("text-[13px] font-semibold leading-tight", part.rest ? "text-muted-foreground" : "text-foreground", card && "text-sm")}>{part.label}</span>
      <span className={cn("min-w-[3.4rem] text-right text-[13px] font-bold tabular-nums text-foreground", card && "text-lg")}>{figureOf(part)}</span>
      <div className="col-start-2 min-w-0">{children}</div>
      {part.amount != null && (
        <span className="self-start pt-0.5 text-right text-[11px] tabular-nums text-muted-foreground" title={`${formatPercent(part.percent)} of ${part.department.name}, ${ofPool}`}>
          {formatPercent(part.percentOfPool)}
        </span>
      )}
    </li>
  );
}

function DepartmentList({ department, parts = department.parts, cards, opened, onOpen, focus, onFocus, partBody, className }) {
  const isOpen = opened === department.key;
  return (
    <section aria-label={department.name} className={cn("min-w-0", className)}>
      {!cards && (
        <Button
          type="button"
          variant="ghost"
          data-department={department.key}
          title={isOpen ? "Back to the whole pool" : `Look into ${department.name}`}
          onClick={() => onOpen(isOpen ? null : department.key)}
          className="h-auto w-full justify-start gap-2 rounded-none border-0 border-b border-border px-1.5 pb-1.5 pt-1 hover:bg-transparent hover:underline"
        >
          <Swatch className="h-2.5 w-2.5 rounded-[3px]" color={department.color} />
          <span className="truncate text-sm font-extrabold text-foreground">{department.name}</span>
          <span className="text-xs font-semibold text-muted-foreground">{formatPercent(department.percent)}</span>
          {department.amount != null && <span className="ml-auto text-base font-extrabold tabular-nums text-foreground">{figureOf(department)}</span>}
        </Button>
      )}
      <ul className={cn("mt-0.5", cards && "mt-0 flex h-full flex-col justify-around gap-2")}>
        {parts.map((part) => (
          <PartRow key={part.id} part={part} card={cards} focus={focus} onFocus={onFocus}>
            {partBody?.(part)}
          </PartRow>
        ))}
      </ul>
    </section>
  );
}

/** Draws the hairlines from the dial to the figures beside it, from where both really stand on the page. */
function drawLeaders({ lines, board, frame, size, opened, focus }) {
  const box = board.getBoundingClientRect();
  const dial = board.querySelector(".dial").getBoundingClientRect();
  const [cx, cy, R] = [dial.left - box.left + dial.width / 2, dial.top - box.top + dial.height / 2, size / 2];
  const wanted = opened
    ? [...board.querySelectorAll("[data-part]")].map((el) => ({ el, span: frame.parts[el.dataset.part], on: focus?.id === el.dataset.part, from: frame.rings.p1 - 0.02 }))
    : [...board.querySelectorAll("[data-department]")].map((el) => ({ el, span: frame.departments[el.dataset.department], on: focus?.key === el.dataset.department, from: frame.rings.p1 }));
  if (!opened && focus?.type === "part") {
    const el = board.querySelector(`[data-part="${CSS.escape(focus.id)}"]`);
    if (el) wanted.push({ el, span: frame.parts[focus.id], on: true, from: (frame.rings.p0 + frame.rings.p1) / 2 });
  }
  const drawn = wanted.flatMap(({ el, span, on, from }) => {
    if (!span || span[1] - span[0] <= 0.01) return [];
    const at = el.getBoundingClientRect();
    const right = at.left > dial.left + dial.width / 2;
    const to = [(right ? at.left : at.right) - box.left + (right ? -4 : 4), at.top - box.top + at.height / 2];
    const { d, dot } = leaderPath({ cx, cy, R, from: from * R, angle: midAngle(span), to });
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    if (on) path.setAttribute("class", "on");
    const circle = document.createElementNS(SVG, "circle");
    circle.setAttribute("cx", dot[0]);
    circle.setAttribute("cy", dot[1]);
    circle.setAttribute("r", on ? 3 : 2);
    return [path, circle];
  });
  lines.replaceChildren(...drawn);
}

/**
 * The Commission dial with every figure written beside it: one sentence, a button for each department,
 * the dial, and the lists. `partBody(part)` adds what a screen needs under a part (its names).
 * `children` is the strip along the bottom.
 */
export default function DialBoard({ dial, label, note, empty, partBody, children }) {
  const [boardRef, width] = useElementWidth();
  const plate = useRef(null);
  const lines = useRef(null);
  const [focus, setFocus] = useState(null);
  const [asked, setAsked] = useState(null);
  const opened = dial.departments.some((d) => d.key === asked) ? asked : null;
  const open = (key) => {
    setAsked(key);
    setFocus(null);
  };
  const { layout, size, start } = fit(width);
  const frame = useMemo(() => layoutDial(dial, opened, start), [dial, opened, start]);
  const shown = focus?.type === "part" && !allParts(dial).some((p) => p.id === focus.id) ? null : focus;

  useEffect(() => {
    if (layout !== "wide") return;
    drawLeaders({ lines: lines.current, board: plate.current, frame, size, opened, focus: shown });
  }, [layout, frame, size, opened, shown]);

  const list = { opened, onOpen: open, focus: shown, onFocus: setFocus, partBody };
  const one = opened && dial.departments.find((d) => d.key === opened);
  const byHeight = (spans) => (a, b) => Math.cos((midAngle(spans(b)) * Math.PI) / 180) - Math.cos((midAngle(spans(a)) * Math.PI) / 180);
  const side = (right) =>
    one ? (
      <DepartmentList key={right} {...list} cards className="flex-1" department={one} parts={one.parts.filter((p) => isOnRight(frame.parts[p.id]) === right).sort(byHeight((p) => frame.parts[p.id]))} />
    ) : (
      dial.departments
        .filter((d) => isOnRight(frame.departments[d.key]) === right)
        .sort(byHeight((d) => frame.departments[d.key]))
        .map((d) => <DepartmentList key={d.key} {...list} department={d} />)
    );
  const face = width > 0 && <CommissionDial dial={dial} size={size} start={start} label={label} note={note} focus={shown} onFocus={setFocus} opened={opened} onOpen={open} />;

  return (
    <section className="overflow-hidden rounded-2xl border border-border pt-4" style={{ background: "var(--dial-stage)" }}>
      <div className="px-3 sm:px-5">
        <div ref={boardRef}>
          <p className="flex min-h-[2.6em] items-center justify-center text-balance text-center text-lg font-semibold leading-snug text-foreground sm:min-h-[1.6em] sm:text-xl">
            <span>
              {empty && !(dial.amount > 0) ? empty : dialSentence(dial, shown, opened).map((text, i) => (i % 2 ? <b key={i} className="font-extrabold tabular-nums">{text}</b> : text))}
            </span>
          </p>
          <div role="group" aria-label="Look into" className="mx-auto mt-2 flex w-fit max-w-full gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:none]">
            {[{ key: null, name: "Whole pool" }, ...dial.departments].map((d) => (
              <Button
                key={d.key ?? "whole"}
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={opened === d.key}
                onClick={() => open(d.key)}
                className={cn("shrink-0 rounded-full text-xs font-bold", opened === d.key ? "border-foreground bg-foreground text-background hover:bg-foreground hover:text-background" : "text-muted-foreground")}
              >
                {d.key && <Swatch color={d.color} />}
                {d.name}
              </Button>
            ))}
          </div>
          {layout === "wide" ? (
            <div ref={plate} className="relative mt-3 grid items-stretch gap-x-[18px] pb-4" style={{ gridTemplateColumns: `minmax(0,1fr) ${size}px minmax(0,1fr)` }}>
              <div className="relative z-10 flex flex-col justify-between gap-3">{side(false)}</div>
              <div className="flex items-center justify-center py-2">{face}</div>
              <div className="relative z-10 flex flex-col justify-between gap-3">{side(true)}</div>
              <svg key={opened ?? "whole"} ref={lines} aria-hidden className="dial-leaders" />
            </div>
          ) : (
            <>
              <div className="flex justify-center py-5">{face}</div>
              <div className={cn("pb-2", layout === "two" && !one && "columns-2 gap-7")}>
                {(one ? [one] : dial.departments).map((d) => (
                  <DepartmentList key={d.key} {...list} department={d} className="mb-4 break-inside-avoid" />
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      {children}
    </section>
  );
}
