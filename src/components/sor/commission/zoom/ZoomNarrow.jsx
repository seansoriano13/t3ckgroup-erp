import { useRef } from "react";
import { cn } from "@/lib/utils";
import { Button } from "../../../ui/button";
import { zoomFrame } from "./zoomGeometry";
import { pieceColours } from "./zoomColours";
import { useGlide } from "./useGlide";
import { PERSON_LEVEL } from "./zoomModel";

/** Under this share of the height a bar is thinner than a full line of words, so its words get smaller. */
const THIN = 0.11;

/** One piece of a level, top to bottom: its name on the left, its amount on the right. */
function Block({ block, level, index, resting, onPress }) {
  const { piece, top, height, opacity } = block;
  const { fill, ink } = pieceColours(piece, level, index);
  const style = { top: `${top * 100}%`, height: `${height * 100}%`, background: fill, color: ink, opacity };
  const line = resting && piece.id === "pool";
  const thin = height < THIN - 1e-6;
  const words = line ? (
    // The pool is a line: the label hangs under it, big enough for a finger.
    <span aria-hidden className="absolute top-full right-2.5 flex h-9 items-center gap-2 rounded-b-lg px-3 text-[13px] font-extrabold" style={{ background: "inherit" }}>
      The pool <span className="tabular-nums">{piece.figures[0]}</span>
    </span>
  ) : (
    <>
      <span className={cn("min-w-0 truncate", !thin && "py-0.5")} title={piece.names[0]}>{piece.names[0]}</span>
      <span className={cn("shrink-0 tabular-nums", !thin && "py-0.5", piece.on ? "font-extrabold" : "font-semibold")}>{piece.figures[0]}</span>
    </>
  );
  const className = cn(
    "absolute inset-x-0 flex min-h-0 justify-between gap-2 rounded-none border-0 border-b-2 border-background px-3 text-left text-[15px] leading-tight font-bold",
    thin && "text-xs leading-tight",
    height > 0.17 && piece.id !== "rest" ? "items-start pt-3" : "items-center",
    top + height > 0.999 && "border-b-0",
    line ? "z-10 min-h-1.5 overflow-visible border-0 p-0" : "overflow-hidden",
  );
  if (!resting || !onPress) return <div aria-hidden className={className} style={style}>{words}</div>;
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={line ? `Zoom into the pool, ${piece.figures[0]}` : `Zoom into ${piece.about}`}
      onClick={onPress}
      className={cn(className, "h-auto w-full transition-none hover:brightness-95 focus-visible:z-20 focus-visible:-outline-offset-4 focus-visible:outline-3 focus-visible:outline-current focus-visible:ring-0 active:not-aria-[haspopup]:translate-y-0 dark:hover:brightness-110")}
      style={style}
    >
      {words}
    </Button>
  );
}

/**
 * One level at a time, for a narrow space. `step` is the level shown; `onStep` moves to another one and
 * `onFollow` follows a piece. Zooming goes into the bright piece.
 */
export default function ZoomNarrow({ levels, step, onStep, onFollow }) {
  const steps = useRef(null);
  // Only a step in or out is a zoom; over a level it simply jumps.
  const [at] = useGlide([step], 480, 1);
  const resting = Math.abs(at - step) < 1e-6;
  const level = levels[step];
  const press = (piece) => {
    if (piece.follow) onFollow(piece.follow);
    onStep(step + 1);
    // The piece pressed is gone: keep the keyboard on the level it opened.
    steps.current?.children[step + 1]?.focus({ preventScroll: true });
  };
  const canPress = (piece) => (step === 0 ? piece.id === "pool" : step < PERSON_LEVEL && !!piece.follow);

  return (
    <div>
      <div ref={steps} role="group" aria-label="Levels" className="grid grid-cols-4 gap-1.5">
        {levels.map((l, i) => (
          <Button
            key={l.key}
            type="button"
            variant="ghost"
            aria-current={i === step ? "step" : undefined}
            onClick={() => onStep(i)}
            className={cn(
              "h-10 min-w-0 justify-start rounded-none border-0 border-t-4 px-0 pt-1 text-[13px] hover:bg-transparent",
              i === step ? "font-extrabold text-foreground" : "font-semibold text-muted-foreground",
            )}
            style={{ borderTopColor: i <= step ? l.color : "var(--mauve-5)" }}
          >
            <span className="truncate">{l.short}</span>
          </Button>
        ))}
      </div>
      <p aria-hidden className="mt-0.5 mb-1.5 flex justify-between gap-3 text-sm font-extrabold text-foreground">
        <span className="min-w-0 truncate">{level.title}</span>
        <span className="shrink-0 tabular-nums">{level.amount}</span>
      </p>
      <div data-testid="zoom-stage" className="relative h-[clamp(200px,calc(100dvh-36rem),380px)] overflow-hidden rounded-xl bg-muted">
        {zoomFrame(levels, at).map((block) => (
          <Block
            key={`${block.level}-${block.piece.id}`}
            block={block}
            level={levels[block.level]}
            index={levels[block.level].pieces.findIndex((p) => p.id === block.piece.id)}
            resting={resting}
            onPress={resting && canPress(block.piece) ? () => press(block.piece) : null}
          />
        ))}
      </div>
    </div>
  );
}

/** Zoom out and Zoom in, under the sentence. */
export function ZoomButtons({ step, onStep }) {
  const last = step === PERSON_LEVEL;
  return (
    <div className="mt-2.5 grid grid-cols-2 gap-2">
      <Button type="button" variant="outline" size="lg" className="h-11 data-disabled:opacity-50" disabled={step === 0} focusableWhenDisabled onClick={() => onStep(step - 1)}>
        Zoom out
      </Button>
      <Button type="button" variant="outline" size="lg" className="h-11" onClick={() => onStep(last ? 0 : step + 1)}>
        {last ? "Start again" : "Zoom in"}
      </Button>
    </div>
  );
}
