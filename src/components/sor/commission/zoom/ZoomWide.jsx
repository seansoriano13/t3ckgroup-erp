import { useId, useRef } from "react";
import { brightSpans, fitting, labelPlace } from "./zoomGeometry";
import { pale, pieceColours } from "./zoomColours";
import { useGlide } from "./useGlide";

/** A column's share of the width. The rest is the three gaps. */
const COLUMN = 0.19;
const ARROW = { ArrowDown: 1, ArrowUp: -1 };

/** The pieces of one column that can be followed: one Tab stop, and the arrow keys go up and down in it. */
function Column({ label, pieces, onFollow, children }) {
  const ref = useRef(null);
  const canFollow = pieces.some((p) => p.follow);
  if (!canFollow) return <g aria-hidden>{children}</g>;
  const onKeyDown = (e) => {
    const piece = e.target.closest("[data-follow]");
    if (!piece) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onFollow(piece.dataset.follow);
    } else if (ARROW[e.key] || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const all = [...ref.current.querySelectorAll("[data-follow]")];
      const at = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : all.indexOf(piece) + ARROW[e.key];
      all[Math.max(0, Math.min(all.length - 1, at))].focus();
    }
  };
  return (
    <g ref={ref} role="toolbar" aria-orientation="vertical" aria-label={label} onKeyDown={onKeyDown} onClick={(e) => {
      const id = e.target.closest("[data-follow]")?.dataset.follow;
      if (id) onFollow(id);
    }}>
      {children}
    </g>
  );
}

/** One piece's box. With `follow` it can be pressed. */
function Box({ piece, tabbable, fill, x, y, width, height, radius = 0 }) {
  const box = (
    <rect x={x} y={y} width={width} height={Math.max(1, height)} rx={radius} style={{ fill }} strokeWidth={2.5}
      className={piece.follow ? "group-hover/piece:stroke-foreground group-focus-visible/piece:stroke-foreground" : undefined} />
  );
  if (!piece.follow) return <g aria-hidden><title>{piece.about}</title>{box}</g>;
  return (
    <g role="button" tabIndex={tabbable ? 0 : -1} data-follow={piece.follow} aria-pressed={!!piece.on} aria-label={`Follow ${piece.about}`}
      className="group/piece cursor-pointer outline-none">
      <title>{piece.about}</title>
      {box}
    </g>
  );
}

/** The name and figure of a piece, as much as fits in it: a box as tall as a line is never left without a word. */
function Words({ piece, x, y, width, height, ink, halo, big }) {
  if (height < 16) return null;
  const style = { fill: ink, pointerEvents: "none", ...(halo && { paintOrder: "stroke", stroke: halo, strokeWidth: 4, strokeLinejoin: "round" }) };
  const room = width - 20;
  if (height >= 50) {
    const figureSize = big ? Math.min(23, width / 9) : 14;
    const nameSize = fitting(piece.names, room, 15) ? 15 : 13;
    const name = fitting(piece.names, room, nameSize);
    const figure = fitting(piece.figures, room, figureSize);
    return (
      <g style={style} aria-hidden>
        {name && <text x={x + 10} y={y + 24} fontSize={nameSize} fontWeight={700}>{name}</text>}
        {figure && <text x={x + 10} y={y + (big ? 50 : 43)} fontSize={figureSize} fontWeight={piece.on ? 800 : 600}>{figure}</text>}
      </g>
    );
  }
  // One line: the longest pair that fits, else the name alone.
  const pair = piece.names.flatMap((n) => piece.figures.map((f) => [n, f])).find(([n, f]) => fitting([`${n}  ${f}`], room, 13));
  const [name, figure] = pair ?? [fitting([...piece.names, ...piece.figures], room, 13)];
  return (
    <g style={style} aria-hidden fontSize={13}>
      {name && <text x={x + 10} y={y + height / 2 + 4.5} fontWeight={700}>{name}</text>}
      {figure && <text x={x + width - 10} y={y + height / 2 + 4.5} textAnchor="end" fontWeight={600}>{figure}</text>}
    </g>
  );
}

/** A department's name and figure over its people's slices. */
function DepartmentWords({ piece, x, y, width, height, halo }) {
  const tall = labelPlace(piece.slices, height, 50);
  // One line inside a slice, where its name and amount fit on one. The amount of the department followed is over the next column too.
  const lines = (piece.on ? piece.figures : piece.figures.slice(0, 1)).map((figure) => `${piece.names[0]}  ${figure}`);
  const line = !tall && fitting(lines, width - 20, 13) ? labelPlace(piece.slices, height, 20) : null;
  const place = tall ?? line ?? { y: 0, bright: false };
  return (
    <Words piece={piece} x={x} y={y + place.y} width={width} height={tall ? 50 : line ? 26 : height}
      ink={place.bright ? piece.ink : "var(--foreground)"} halo={tall || line ? null : halo} />
  );
}

/** The tinted shape that opens a bright piece into the whole next column, with that step's percentage on it. */
function Fan({ x0, x1, from, to, height, step, gradient }) {
  const middle = (x0 + x1) / 2;
  const [a, b] = [from * height, Math.max(from * height + 3, to * height)];
  const centre = (a + b) / 2;
  const room = x1 - x0;
  const size = room > 74 ? (step.length > 4 ? 18 : 23) : step.length > 4 ? 11.5 : 15;
  return (
    <g aria-hidden>
      <path d={`M${x0} ${a}C${middle} ${a} ${middle} 0 ${x1} 0V${height}C${middle} ${height} ${middle} ${b} ${x0} ${b}Z`} fill={`url(#${gradient})`} />
      <text x={x1 - 4} y={centre + (height / 2 - centre) * 0.86 + size * 0.35} textAnchor="end" fontSize={size} fontWeight={800} style={{ fill: "var(--foreground)" }}>{step}</text>
    </g>
  );
}

/** The four levels side by side, each a close-up of the bright piece before it. */
export default function ZoomWide({ levels, width, onFollow }) {
  const gradient = useId();
  const spans = useGlide(brightSpans(levels), 380);
  const column = width * COLUMN;
  const gap = (width - column * 4) / 3;
  const height = Math.max(340, Math.min(430, width * 0.4));
  const { color } = levels[0];

  return (
    <div>
      <div aria-hidden className="mb-2.5 grid justify-between" style={{ gridTemplateColumns: `repeat(4, ${COLUMN * 100}%)` }}>
        {levels.map((level) => (
          <div key={level.key} className="min-w-0">
            <p className="truncate text-base leading-6 font-extrabold tracking-tight text-foreground" title={level.title}>{level.title}</p>
            <p className="truncate text-sm font-bold tabular-nums text-foreground">{level.amount}</p>
            <p className="line-clamp-2 min-h-8 text-xs leading-4 text-muted-foreground" title={level.rule}>{level.rule}</p>
          </div>
        ))}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="block max-w-full overflow-visible tabular-nums" role="group" aria-label="The commission, from the contract to one person">
        <defs>
          <linearGradient id={gradient}>
            <stop style={{ stopColor: color, stopOpacity: 0.55 }} />
            <stop offset={1} style={{ stopColor: color, stopOpacity: 0.1 }} />
          </linearGradient>
        </defs>
        {levels.slice(0, 3).map((level, i) => {
          const x = i * (column + gap);
          return <Fan key={level.key} x0={x + column + 3} x1={x + column + gap - 3} from={spans[i * 2]} to={spans[i * 2 + 1]} height={height} step={levels[i + 1].step} gradient={gradient} />;
        })}
        {levels.map((level, i) => {
          const x = i * (column + gap);
          const isPool = level.key === "pool";
          // The pool shows every person as a slice of their department.
          const pressable = isPool ? level.pieces.flatMap((p) => p.slices) : level.pieces;
          const first = pressable.find((p) => p.follow && p.on) ?? pressable.find((p) => p.follow);
          return (
            <Column key={level.key} label={isPool ? "People in the pool" : `People in ${level.title}`} pieces={pressable} onFollow={onFollow}>
              {level.pieces.map((piece, index) => {
                const [y, h] = [piece.from * height, (piece.to - piece.from) * height];
                const { fill, ink } = pieceColours(piece, level, index);
                const place = { x, y: y + 0.75, width: column, height: h - 1.5 };
                if (!isPool) {
                  return (
                    <g key={piece.id}>
                      <Box piece={piece} tabbable={piece === first} fill={fill} {...place} height={Math.max(piece.id === "pool" ? 3 : 1, h - 1.5)} radius={h > 10 ? 4 : 0} />
                      <Words piece={piece} x={x} y={y} width={column} height={h} ink={ink} big={level.key === "person" && piece.on} />
                    </g>
                  );
                }
                const base = piece.on ? pale(piece.color, 52) : pale(piece.color, 24);
                return (
                  <g key={piece.id}>
                    {piece.slices.map((slice, n) => (
                      <Box
                        key={slice.id}
                        piece={slice}
                        tabbable={slice === first}
                        fill={slice.on ? piece.color : pale(piece.color, (piece.on ? 52 : 24) - (n % 2) * (piece.on ? 12 : 8))}
                        x={x}
                        y={y + slice.from * h + 0.75}
                        width={column}
                        height={(slice.to - slice.from) * h - 1.2}
                      />
                    ))}
                    <DepartmentWords piece={piece} x={x} y={y} width={column} height={h} halo={base} />
                  </g>
                );
              })}
            </Column>
          );
        })}
      </svg>
    </div>
  );
}
