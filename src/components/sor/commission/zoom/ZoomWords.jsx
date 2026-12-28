import { fitting, fittingOrCut } from "./zoomGeometry";

/** The name and figure of a piece, as much as fits in it: a box as tall as a line is never left without a word. `size` is that of a single line, `least` how tall a box must be for one. */
export function Words({ piece, x, y, width, height, ink, halo, big, size = 13, least = 16 }) {
  if (height < least) return null;
  const style = { fill: ink, pointerEvents: "none", ...(halo && { paintOrder: "stroke", stroke: halo, strokeWidth: 4, strokeLinejoin: "round" }) };
  const room = width - 20;
  if (height >= 50) {
    const figureSize = big ? Math.min(23, width / 9) : size + 1;
    const nameSize = fitting(piece.names, room, size + 2) ? size + 2 : size;
    const name = fittingOrCut(piece.names, room, nameSize);
    const figure = fitting(piece.figures, room, figureSize);
    return (
      <g style={style} aria-hidden>
        <text x={x + 10} y={y + 24} fontSize={nameSize} fontWeight={700}>{name}</text>
        {figure && <text x={x + 10} y={y + (big ? 50 : 43)} fontSize={figureSize} fontWeight={piece.on ? 800 : 600}>{figure}</text>}
      </g>
    );
  }
  // One line: the longest pair that fits, else the name alone.
  const pair = piece.names.flatMap((n) => piece.figures.map((f) => [n, f])).find(([n, f]) => fitting([`${n}  ${f}`], room, size));
  const [name, figure] = pair ?? [fitting([...piece.names, ...piece.figures], room, size)];
  return (
    <g style={style} aria-hidden fontSize={size}>
      {name && <text x={x + 10} y={y + height / 2 + 4.5} fontWeight={700}>{name}</text>}
      {figure && <text x={x + width - 10} y={y + height / 2 + 4.5} textAnchor="end" fontWeight={600}>{figure}</text>}
    </g>
  );
}
