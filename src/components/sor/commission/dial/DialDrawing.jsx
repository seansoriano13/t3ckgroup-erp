import { memo } from "react";
import { formatPercent } from "../commissionView";
import { arcLength, arcPath, guilloche, midAngle, pointAt, scaleMarks, scaleNumber, textArc, uprightAngle } from "./dialGeometry";
import { allParts, figureOf, partColor, partStrength, shortNames } from "./dialModel";

const f2 = (n) => Math.round(n * 100) / 100;

const Waves = memo(function Waves({ c, r, mask }) {
  return <path d={guilloche(c, r)} mask={mask} fill="none" style={{ stroke: "var(--dial-waves)" }} strokeWidth={0.55} opacity={0.75} />;
});

/** The scale round the edge: pesos, or per cent when amounts are not shown. */
const Scale = memo(function Scale({ c, R, frame, size }) {
  const percent = !(frame.scale > 0);
  const marks = scaleMarks(c, R, frame, percent ? 100 : frame.scale);
  const font = Math.max(7.5, Math.min(10.5, size * 0.019));
  const [x0, y0] = pointAt(c, R * 0.916, frame.start).map(f2);
  const [ix, iy] = pointAt(c, R * 0.958, frame.start).map(f2);
  const write = (key, x, y, angle, text, style) => (
    <text key={key} x={x} y={y} textAnchor="middle" dominantBaseline="central" transform={`rotate(${f2(uprightAngle(angle))} ${x} ${y})`} style={style}>
      {text}
    </text>
  );
  return (
    <g fill="none" aria-hidden>
      <path d={marks.short} strokeWidth={0.7} style={{ stroke: "var(--dial-tick)" }} />
      <path d={marks.half} strokeWidth={1} style={{ stroke: "var(--dial-tick)" }} />
      <path d={marks.long} strokeWidth={1.4} style={{ stroke: "var(--dial-mark)" }} />
      {size >= 300 &&
        marks.numbers.map((n) =>
          write(n.value, n.at[0], n.at[1], n.angle, percent ? formatPercent(n.value) : scaleNumber(n.value), { fill: "var(--dial-number)", fontSize: font, fontWeight: 700, letterSpacing: ".04em" }),
        )}
      {write("zero", x0, y0, frame.start, "0", { fill: "var(--dial-mark)", fontSize: font + 0.5, fontWeight: 800 })}
      <path d={`M${ix} ${iy - 5}l3.2 5l-3.2 5l-3.2-5z`} transform={`rotate(${f2(frame.start)} ${ix} ${iy})`} style={{ fill: "var(--dial-mark)" }} />
    </g>
  );
});

/** Words that follow the curve of their ring. */
function CurvedText({ id, r, c, span, children, style }) {
  return (
    <>
      <path id={id} d={textArc(c, r, span)} fill="none" />
      <text dy=".35em" style={{ pointerEvents: "none", ...style }}>
        <textPath href={`#${id}`} startOffset="50%" textAnchor="middle">
          {children}
        </textPath>
      </text>
    </>
  );
}

/** Where a figure of `w` by `h` fits wholly inside a piece of the outer ring, or null. */
function roomFor({ c, p0, p1, span, w, h }) {
  const inside = (x, y) => {
    const [dx, dy] = [x - c, y - c];
    const r = Math.hypot(dx, dy);
    const at = (((Math.atan2(dx, -dy) * 180) / Math.PI - span[0]) % 360 + 360) % 360;
    return r > p0 + 1 && r < p1 - 1 && (at <= span[1] - span[0] + 1 || at >= 359);
  };
  for (const k of [0.5, 0.62, 0.38, 0.72, 0.28]) {
    const [x, y] = pointAt(c, p0 + (p1 - p0) * k, midAngle(span));
    if ([[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([i, j]) => inside(x + (i * w) / 2, y + (j * h) / 2))) return [f2(x), f2(y)];
  }
  return null;
}

/** The words on one part: along the ring on the whole dial, upright with its amount when its department is opened. */
function PartWords({ part, span, id, c, p0, p1, size, opened, dim }) {
  const font = Math.max(9, Math.min(12, size * 0.022));
  const ink = part.fund || part.rest ? "var(--dial-mark)" : partStrength(part) < 84 ? "var(--dial-on-light)" : part.department.ink;
  const style = { fill: ink, fontWeight: 700, opacity: dim ? 0.3 : 1 };
  const width = span[1] - span[0];
  if (!opened) {
    const r = (p0 + p1) / 2;
    const text = width >= 30 && shortNames(part.label).find((t) => t.length * font * 0.6 <= arcLength(r, span) - 8);
    return text ? <CurvedText id={id} c={c} r={r} span={span} style={{ ...style, fontSize: font }}>{text}</CurvedText> : null;
  }
  if (width < 17 || part.fund) return null;
  const amount = figureOf(part);
  const amountWidth = amount.length * (font + 1) * 0.58;
  const both = shortNames(part.label)
    .map((name) => ({ name, at: roomFor({ c, p0, p1, span, w: Math.max(amountWidth, name.length * font * 0.62), h: font * 2 + 3 }) }))
    .find((o) => o.at);
  const at = both?.at ?? roomFor({ c, p0, p1, span, w: amountWidth, h: font + 3 });
  if (!at) return null;
  return (
    <g style={{ ...style, pointerEvents: "none" }} textAnchor="middle">
      {both && <text x={at[0]} y={f2(at[1] - font * 0.4)} style={{ fontSize: font - 0.5 }}>{both.name}</text>}
      <text x={at[0]} y={f2(at[1] + font * (both ? 0.85 : 0.35))} style={{ fontSize: font + 1, fontWeight: 800 }}>{amount}</text>
    </g>
  );
}

/**
 * The Commission dial as one picture: departments on the inner ring, their parts on the outer one, a
 * scale round the edge. It only draws `frame` (dialGeometry); CommissionDial moves it, and the printed
 * sheet uses it as it is (`paper`). Sizes are in pixels of a `size` by `size` square.
 */
export default function DialDrawing({ id, dial, frame, size, focus = null, opened = null, paper = false, ...svg }) {
  const c = size / 2;
  const R = size / 2;
  const [p0, p1, d0, d1, well] = [frame.rings.p0, frame.rings.p1, frame.rings.d0, frame.rings.d1, frame.rings.well].map((r) => r * R);
  const gap = Math.max(0.55, Math.min(1.3, size * 0.0021));
  const departmentFont = Math.max(9, Math.min(12.5, (d1 - d0) * 0.34));
  const isOn = (part) => (focus.type === "part" ? focus.id === part.id : focus.key === part.department.key);
  const focusDepartment = focus?.type === "department" ? focus.key : focus?.type === "part" ? allParts(dial).find((p) => p.id === focus.id)?.department.key : null;

  // Light from above on a ring, like enamel.
  const enamel = (name, a, b) => (
    <radialGradient id={`${id}-${name}`} gradientUnits="userSpaceOnUse" cx={c} cy={c} r={b}>
      <stop offset={a / b} stopColor="#14002e" stopOpacity={0.26} />
      <stop offset={a / b + (1 - a / b) * 0.42} stopColor="#14002e" stopOpacity={0} />
      <stop offset={a / b + (1 - a / b) * 0.86} stopColor="#fff" stopOpacity={0.05} />
      <stop offset={1} stopColor="#fff" stopOpacity={0.26} />
    </radialGradient>
  );

  return (
    <svg viewBox={`0 0 ${size} ${size}`} {...svg}>
      <defs>
        {enamel("outer", p0, p1)}
        {enamel("inner", d0, d1)}
        <radialGradient id={`${id}-well`} cx="50%" cy="38%" r="62%">
          <stop offset={0} style={{ stopColor: "var(--dial-well-light)" }} />
          <stop offset={1} style={{ stopColor: "var(--dial-well)" }} />
        </radialGradient>
        <radialGradient id={`${id}-fade`} gradientUnits="userSpaceOnUse" cx={c} cy={c} r={well}>
          <stop offset={0.48} stopColor="#000" />
          <stop offset={0.86} stopColor="#fff" />
        </radialGradient>
        <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x={0} y={0} width={size} height={size}>
          <rect width={size} height={size} fill={`url(#${id}-fade)`} />
        </mask>
        {dial.departments.map((d, i) => (
          <pattern key={d.key} id={`${id}-fund-${i}`} patternUnits="userSpaceOnUse" width={4.5} height={4.5} patternTransform="rotate(45)">
            <rect width={4.5} height={4.5} style={{ fill: `color-mix(in srgb, ${d.color} 26%, var(--dial-face-light))` }} />
            <rect width={2} height={4.5} style={{ fill: d.color }} />
          </pattern>
        ))}
      </defs>

      {paper && (
        <>
          <circle cx={c} cy={c} r={R - 1} strokeWidth={1.5} style={{ fill: "var(--dial-face)", stroke: "var(--dial-rim)" }} />
          <circle cx={c} cy={c} r={R - 4.5} fill="none" strokeWidth={1} style={{ stroke: "var(--dial-rim)" }} opacity={0.5} />
        </>
      )}
      <Scale c={c} R={R} frame={frame} size={size} />

      <path d={arcPath(c, p0, p1, [0, 360])} fillRule="evenodd" style={{ fill: "color-mix(in srgb, var(--dial-tick) 16%, transparent)" }} />
      {dial.departments.flatMap((d, i) =>
        d.parts.map((part) => {
          const span = frame.parts[part.id];
          if (span[1] - span[0] <= 0.001) return null;
          const on = focus && isOn(part);
          // What is pointed at steps out of the ring a little.
          const [dx, dy] = on && focus.type === "part" ? pointAt(0, size * 0.014, midAngle(span)) : [0, 0];
          return (
            <path
              key={part.id}
              className="dial-part"
              d={arcPath(c, p0, p1, span)}
              strokeWidth={span[1] - span[0] < 2.2 ? gap * 0.55 : gap}
              strokeLinejoin="round"
              style={{ fill: part.fund ? `url(#${id}-fund-${i})` : partColor(part), stroke: "var(--dial-face)", opacity: focus && !on ? 0.3 : 1, transform: `translate(${f2(dx)}px, ${f2(dy)}px)` }}
            />
          );
        }),
      )}
      <path d={arcPath(c, p0, p1, [0, 360])} fillRule="evenodd" fill={`url(#${id}-outer)`} pointerEvents="none" />

      {dial.departments.map((d) => {
        const on = focusDepartment ? focusDepartment === d.key : !opened || opened === d.key;
        return <path key={d.key} className="dial-part" d={arcPath(c, d0, d1, frame.departments[d.key])} strokeWidth={gap * 1.7} style={{ fill: d.color, stroke: "var(--dial-face)", opacity: on ? 1 : 0.26 }} />;
      })}
      <path d={arcPath(c, d0, d1, [0, 360])} fillRule="evenodd" fill={`url(#${id}-inner)`} pointerEvents="none" />
      {[p1, d1].map((r, i) => (
        <circle key={i} cx={c} cy={c} r={r - 0.6} fill="none" stroke="#fff" strokeOpacity={0.28} strokeWidth={0.7} pointerEvents="none" />
      ))}

      {!opened &&
        dial.departments.map((d, i) => {
          const span = frame.departments[d.key];
          const percent = formatPercent(d.percent);
          const names = shortNames(d.name);
          const text = [`${d.name}  ${percent}`, ...names, percent].find((t) => t.length * departmentFont * 0.6 <= arcLength((d0 + d1) / 2, span) - 10);
          return text ? (
            <CurvedText key={d.key} id={`${id}-d${i}`} c={c} r={(d0 + d1) / 2} span={span} style={{ fill: d.ink, fontSize: departmentFont, fontWeight: 800, opacity: focusDepartment && focusDepartment !== d.key ? 0.35 : 1 }}>
              {text}
            </CurvedText>
          ) : null;
        })}
      {dial.departments.flatMap((d, i) =>
        opened && opened !== d.key
          ? []
          : d.parts.map((part, j) => (
              <PartWords key={part.id} part={part} span={frame.parts[part.id]} id={`${id}-p${i}-${j}`} c={c} p0={p0} p1={p1} size={size} opened={!!opened} dim={!!focus && !isOn(part)} />
            )),
      )}

      <circle cx={c} cy={c + 2.5} r={well + 1} fill="#14002e" opacity={0.13} />
      <circle cx={c} cy={c} r={well} fill={`url(#${id}-well)`} strokeWidth={1.5} style={{ stroke: "var(--dial-face-light)" }} />
      <Waves c={c} r={Math.round(well)} mask={`url(#${id}-mask)`} />
      <circle cx={c} cy={c} r={well - 4} fill="none" strokeWidth={0.6} opacity={0.55} style={{ stroke: "var(--dial-tick)" }} />
    </svg>
  );
}
