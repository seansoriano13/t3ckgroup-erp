import { useEffect, useId, useMemo, useRef } from "react";
import { formatPercent } from "../commissionView";
import DialDrawing from "./DialDrawing";
import RollingAmount from "./RollingAmount";
import { dialHit, layoutDial, midAngle } from "./dialGeometry";
import { allParts, figureOf } from "./dialModel";
import { useMovingFrame } from "./useMovingFrame";
import "./dial.css";

/** What the centre says: the pool, the opened department, or whatever is pointed at. */
function centreOf({ dial, focus, opened, label, note }) {
  const part = focus?.type === "part" && allParts(dial).find((p) => p.id === focus.id);
  const ofPool = (item) => `${formatPercent(item.percentOfPool ?? item.percent)} of the pool`;
  if (part) return { label: part.people.length === 1 ? part.people[0].name : part.label, item: part, note: ofPool(part) };
  const department = dial.departments.find((d) => d.key === (focus?.type === "department" ? focus.key : opened));
  if (department) return { label: department.name, item: department, note: ofPool(department) };
  return { label, item: { amount: dial.amount, percent: 100 }, note };
}

/** A small hand on the rim that travels to whatever is pointed at, the short way round. */
function Hand({ size, angle }) {
  const ref = useRef(null);
  const at = useRef(0);
  useEffect(() => {
    if (angle == null) return;
    at.current += ((((angle - at.current) % 360) + 540) % 360) - 180;
    ref.current.style.transform = `rotate(${at.current}deg)`;
  }, [angle]);
  return (
    <svg ref={ref} aria-hidden viewBox={`0 0 ${size} ${size}`} className="dial-hand" style={{ opacity: angle == null ? 0 : 1 }}>
      <path d={`M${size / 2 - 6} -3h12l-6 ${size * 0.032}z`} strokeWidth={1.2} strokeLinejoin="round" style={{ fill: "var(--dial-mark)", stroke: "var(--dial-face-light)" }} />
    </svg>
  );
}

/**
 * The Commission dial on screen: a watch-like face where angle is money. Point at a part to read it in
 * the centre; press a department to spread it over the full circle, and the centre to come back.
 * Everything it says is also in the lists beside it (DialBoard), which work without a pointer.
 */
export default function CommissionDial({ dial, size, start, label, note, focus, onFocus, opened, onOpen }) {
  const id = useId();
  const target = useMemo(() => layoutDial(dial, opened, start), [dial, opened, start]);
  const frame = useMovingFrame(target);
  const centre = centreOf({ dial, focus, opened, label, note });
  const well = (size / 2) * target.rings.well;

  const hitAt = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    return dialHit(frame, (event.clientX - box.left) / (box.width / 2) - 1, (event.clientY - box.top) / (box.height / 2) - 1);
  };
  const point = (event) => {
    if (event.pointerType === "touch") return;
    const hit = hitAt(event);
    event.currentTarget.style.cursor = hit && (hit.type !== "centre" || opened) ? "pointer" : "";
    onFocus(hit?.type === "centre" ? null : hit);
  };
  const press = (event) => {
    const hit = hitAt(event);
    if (hit?.type === "department") onOpen(hit.key === opened ? null : hit.key);
    else if (hit?.type === "centre") onOpen(null);
    // A finger has no hover: a tap on a part reads it.
    else onFocus(hit);
  };
  const span = focus?.type === "part" ? target.parts[focus.id] : focus?.type === "department" ? target.departments[focus.key] : null;
  const amount = centre.item.amount;
  const digits = amount == null ? 4 : figureOf(centre.item).length;

  return (
    <div className="dial" style={{ "--d": `${size}px` }}>
      <span aria-hidden className="dial-lift" />
      <span aria-hidden className="dial-bezel" />
      <span aria-hidden className="dial-face" />
      <DialDrawing
        id={id}
        dial={dial}
        frame={frame}
        size={size}
        focus={focus}
        opened={opened}
        role="img"
        aria-label={`${label}, split by department and position. The figures are in the lists beside it.`}
        onPointerMove={point}
        onPointerLeave={(event) => event.pointerType !== "touch" && onFocus(null)}
        onClick={press}
      />
      <span key={opened ?? "whole"} aria-hidden className="dial-glint" />
      <Hand size={size} angle={span ? midAngle(span) : null} />
      <div className="dial-centre" style={{ width: well * 2 - 18 }}>
        <span className="dial-centre-label">{centre.label}</span>
        <span className="dial-centre-figure" style={{ fontSize: Math.min(size * 0.082, (well * 2 - 26) / (digits * 0.53)) }}>
          {amount == null ? figureOf(centre.item) : <RollingAmount value={amount} />}
        </span>
        <span className="dial-centre-note">{centre.note}</span>
      </div>
    </div>
  );
}
