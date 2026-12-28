// The left-to-right figure and its lists on the printed Commission Computation Sheet. Drawn once, as
// markup (lib/pdf/commissionComputationColour.js, which also holds the styles): no hooks, no classes of the
// app. Nobody can press on paper, so every department is open at once instead of one person at a time.
import { formatPHP } from "../../../../constants/sor";
import { formatPercent } from "../commissionView";
import { computationSplit } from "../poolSplit";
import { computationZoom, splitStart } from "./splitZoom";
import { pale, pieceColours } from "./zoomColours";
import { Words } from "./ZoomWords";
import { zoomLevels } from "./zoomModel";

const [WIDTH, HEIGHT, TOP] = [690, 344, 46];
/** The three columns: the contract, the pool by department, and everyone in it. */
const COLUMNS = [{ x: 0, width: 164 }, { x: 212, width: 190 }, { x: 438, width: 252 }];
const f1 = (n) => Math.round(n * 10) / 10;

/** The tinted shape from a span of one column to a span of the next. */
function Band({ from, a, b, fill }) {
  const [x0, x1] = [COLUMNS[from].x + COLUMNS[from].width + 2, COLUMNS[from + 1].x - 2];
  const middle = (x0 + x1) / 2;
  return <path d={`M${x0} ${f1(a[0])}C${middle} ${f1(a[0])} ${middle} ${f1(b[0])} ${x1} ${f1(b[0])}V${f1(b[1])}C${middle} ${f1(b[1])} ${middle} ${f1(a[1])} ${x0} ${f1(a[1])}Z`} style={{ fill }} />;
}

const Heading = ({ column, title, amount }) => (
  <g>
    <text x={COLUMNS[column].x} y={14} fontSize={12} fontWeight={700} style={{ fill: "var(--foreground)" }}>{title}</text>
    <text x={COLUMNS[column].x} y={30} fontSize={11} fontWeight={600} style={{ fill: "var(--foreground)" }}>{amount}</text>
  </g>
);

function Piece({ piece, column, span: [from, to], fill, ink }) {
  const { x, width } = COLUMNS[column];
  return (
    <g>
      <rect x={x} y={f1(from + 0.6)} width={width} height={f1(Math.max(1, to - from - 1.2))} rx={to - from > 10 ? 3 : 0} style={{ fill }} />
      <Words piece={piece} x={x} y={from} width={width} height={to - from} ink={ink} size={11} least={13} />
    </g>
  );
}

/** From the contract to the pool, its departments and everyone in them, each to scale. Amounts only: the lists under it have the percentages. */
export function PaperZoom({ result, values }) {
  const model = computationZoom(computationSplit(result), result, values);
  const start = splitStart(model);
  if (!start) return null;
  const [contract, pool] = zoomLevels(model, start.id);
  const y = (share) => TOP + share * HEIGHT;
  const bright = contract.pieces.find((p) => p.on);
  return (
    <svg className="cc-zoom" viewBox={`0 0 ${WIDTH} ${TOP + HEIGHT}`} role="img" aria-label="How the Commission Pool splits">
      <Heading column={0} title={contract.title} amount={contract.amount} />
      <Heading column={1} title={pool.title} amount={pool.amount} />
      <Heading column={2} title="Who gets it" amount={`${pool.pieces.reduce((n, d) => n + d.slices.length, 0)} parts of the pool`} />
      <Band from={0} a={[y(bright.from), Math.max(y(bright.from) + 1.5, y(bright.to))]} b={[y(0), y(1)]} fill="var(--mauve-3)" />
      {contract.pieces.map((p, i) => {
        // The path starts from the pool as a whole, so it has no department's colour.
        const { fill, ink } = p.on ? { fill: "var(--foreground)", ink: "var(--background)" } : pieceColours(p, contract, i);
        return <Piece key={p.id} piece={p} column={0} span={[y(p.from), y(p.to)]} fill={fill} ink={ink} />;
      })}
      {pool.pieces.map((d) => (
        <g key={d.id}>
          <Band from={1} a={[y(d.from), y(d.to)]} b={[y(d.from), y(d.to)]} fill={pale(d.color, 22)} />
          <Piece piece={{ ...d, figures: d.figures.slice(0, 1) }} column={1} span={[y(d.from), y(d.to)]} fill={d.color} ink={d.ink} />
          {d.slices.map((s, i) => {
            const at = (share) => y(d.from + share * (d.to - d.from));
            const piece = { ...s, names: s.label ? [`${s.name}, ${s.label}`, s.name] : [s.name], figures: [formatPHP(s.amount)] };
            return <Piece key={s.id} piece={piece} column={2} span={[at(s.from), at(s.to)]} fill={pale(d.color, [34, 22][i % 2])} ink="var(--foreground)" />;
          })}
        </g>
      ))}
    </svg>
  );
}

/** Every department with its positions and names, in three columns. */
export function PaperLists({ result }) {
  return (
    <div className="cc-lists">
      {computationSplit(result).departments.map((d) => (
        <section key={d.key} className="cc-list">
          <h4 style={{ borderColor: d.color }}>
            <span>{d.name}</span>
            <span>{formatPHP(d.amount)}</span>
          </h4>
          {d.parts.map((p) => (
            <div key={p.id} className="cc-row">
              <div>{p.label}</div>
              <b>{formatPHP(p.amount)}</b>
              {p.people.length === 0 ? (
                <>
                  <span>{p.fund ? "Kept as a fund" : p.rest ? "" : "No name yet"}</span>
                  <em>{formatPercent(p.percentOfPool)}</em>
                </>
              ) : (
                p.people.map((person, i) => (
                  <PersonLine key={i} name={person.name} figure={p.people.length > 1 ? formatPHP(person.amount) : formatPercent(p.percentOfPool)} />
                ))
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

const PersonLine = ({ name, figure }) => (
  <>
    <span className="named">{name}</span>
    <em>{figure}</em>
  </>
);
