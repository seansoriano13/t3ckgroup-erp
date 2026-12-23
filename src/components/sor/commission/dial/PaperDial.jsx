// The Commission dial and its lists on the printed Commission Computation Sheet. Drawn once, as
// markup (lib/pdf/commissionComputationColour.js, which also holds the styles): no hooks, no classes of the app.
import { formatPHP } from "../../../../constants/sor";
import DialDrawing from "./DialDrawing";
import { BALANCED_START, layoutDial, midAngle, placeLabels, pointAt } from "./dialGeometry";
import { computationDial, partColor } from "./dialModel";

const [WIDTH, HEIGHT, SIZE] = [690, 360, 344];
const f2 = (n) => Math.round(n * 100) / 100;

/** The dial with each department"s name and amount beside it. */
export function PaperDial({ result }) {
  const dial = computationDial(result);
  const frame = layoutDial(dial, null, BALANCED_START);
  const [cx, cy, R] = [WIDTH / 2, HEIGHT / 2, SIZE / 2];
  const labels = placeLabels(dial.departments.map((d) => ({ department: d, span: frame.departments[d.key] })), { cy, R, top: 26, bottom: HEIGHT - 26, gap: 52 });
  const pool = formatPHP(dial.amount);
  return (
    <svg className="cc-dial" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="How the Commission Pool splits">
      <DialDrawing id="paper" dial={dial} frame={frame} size={SIZE} paper x={cx - R} y={cy - R} width={SIZE} height={SIZE} />
      <text x={cx} y={cy - 8} textAnchor="middle" fontSize={10} fontWeight={600} fill="#6E6A61">Commission Pool</text>
      <text x={cx} y={cy + 13} textAnchor="middle" fontSize={Math.min(19, 230 / pool.length)} fontWeight={700} fill="#221F1A">{pool}</text>
      {labels.map(({ department: d, span, right, y }) => {
        const [x0, y0] = pointAt(0, R * 0.83, midAngle(span));
        const [x1, y1] = pointAt(0, R + 6, midAngle(span));
        const x = right ? cx + R + 30 : cx - R - 30;
        const toward = right ? -1 : 1;
        return (
          <g key={d.key} textAnchor={right ? "start" : "end"}>
            <path d={`M${f2(cx + x0)} ${f2(cy + y0)}L${f2(cx + x1)} ${f2(cy + y1)}L${x + toward * 16} ${f2(y)}H${x + toward * 4}`} fill="none" stroke="#8e8c99" strokeWidth={0.8} />
            <circle cx={f2(cx + x0)} cy={f2(cy + y0)} r={2} fill="#211f26" />
            <text x={x} y={f2(y - 11)} fontSize={11} fontWeight={700} fill="#221F1A">{d.name}</text>
            <text x={x} y={f2(y + 6)} fontSize={15} fontWeight={700} fill="#221F1A">{formatPHP(d.amount)}</text>
            <text x={x} y={f2(y + 19)} fontSize={9.5} fontWeight={500} fill="#6E6A61">{`${Number(d.percent.toFixed(2))}% of the pool`}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** Every department with its positions and names, in three columns. */
export function PaperLists({ result }) {
  const percent = (value) => `${Number(value.toFixed(2))}%`;
  return (
    <div className="cc-lists">
      {computationDial(result).departments.map((d) => (
        <section key={d.key} className="cc-list">
          <h4 style={{ borderColor: d.color }}>
            <span>{d.name}</span>
            <span>{formatPHP(d.amount)}</span>
          </h4>
          {d.parts.map((p) => (
            <div key={p.id} className="cc-row">
              <i style={{ background: partColor(p) }} />
              <div>{p.label}</div>
              <b>{formatPHP(p.amount)}</b>
              {p.people.length === 0 ? (
                <>
                  <span>{p.fund ? "Kept as a fund" : p.rest ? "" : "No name yet"}</span>
                  <em>{percent(p.percentOfPool)}</em>
                </>
              ) : (
                p.people.map((person, i) => (
                  <PersonLine key={i} name={person.name} figure={p.people.length > 1 ? formatPHP(person.amount) : percent(p.percentOfPool)} />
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
