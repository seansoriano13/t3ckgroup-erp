// Where everything on the Commission dial sits. Angles are in degrees, 0 at 12 o'clock, clockwise.
// Pure: a dial (see dialModel.js) in, angles and SVG paths out.

const rad = (a) => (a * Math.PI) / 180;
const r2 = (n) => Math.round(n * 100) / 100;
const turn = (a) => ((a % 360) + 360) % 360;

/** The point at angle `a` on a circle of radius `r` around (c, c). */
export const pointAt = (c, r, a) => [c + r * Math.sin(rad(a)), c - r * Math.cos(rad(a))];

/** Where the first department starts on a dial with its figures on both sides: Sales then sits right, and the labels balance. */
export const BALANCED_START = 36;

/** Radii as shares of the dial's: the outer ring (parts), the inner ring (departments), the centre. */
const RINGS = {
  whole: { p0: 0.622, p1: 0.828, d0: 0.462, d1: 0.606, well: 0.446 },
  opened: { p0: 0.53, p1: 0.828, d0: 0.452, d1: 0.508, well: 0.436 },
};

/** A share of the ring: by pesos when there are any, by percentages when there are none to show. */
const weights = (items) => {
  const byAmount = items.some((x) => x.amount > 0);
  const sizes = items.map((x) => (byAmount ? x.amount : x.percent) || 0);
  const total = sizes.reduce((sum, x) => sum + x, 0) || 1;
  return sizes.map((x) => x / total);
};

/** Lays the items around from `from`, over `span` degrees. */
function around(items, from, span) {
  let at = from;
  return weights(items).map((w) => {
    const start = at;
    at += w * span;
    return [start, at];
  });
}

/**
 * The whole dial, or one department (`opened`, its key) spread over the full circle.
 * Gives `{ departments: {key: [a0, a1]}, parts: {id: [a0, a1]}, rings, scale, start }`.
 */
export function layoutDial(dial, opened = null, start = 0) {
  const departments = {};
  const parts = {};
  around(dial.departments, start, 360).forEach((span, i) => {
    const d = dial.departments[i];
    departments[d.key] = span;
    around(d.parts, span[0], span[1] - span[0]).forEach((s, j) => (parts[d.parts[j].id] = s));
  });
  const at = dial.departments.findIndex((d) => d.key === opened);
  if (at >= 0)
    dial.departments.forEach((d, i) => {
      // The others fold away to the side they came from.
      const spans = i === at ? around(d.parts, 0, 360) : d.parts.map(() => (i < at ? [0, 0] : [360, 360]));
      spans.forEach((s, j) => (parts[d.parts[j].id] = s));
    });
  return {
    departments,
    parts,
    rings: { ...RINGS[at >= 0 ? "opened" : "whole"] },
    // What the scale around the edge counts: pesos, or per cent when no amounts are shown.
    scale: at >= 0 ? dial.departments[at].amount : dial.amount,
    start: at >= 0 ? 0 : start,
  };
}

const mix = (a, b, t) => a + (b - a) * t;
const mixSpans = (from, to, t) =>
  Object.fromEntries(Object.entries(to).map(([key, b]) => [key, (from[key] ?? [b[0], b[0]]).map((a, i) => mix(a, b[i], t))]));

/** The frame `t` (0 to 1) of the way between two layouts. */
export function mixFrames(from, to, t) {
  if (t >= 1) return to;
  return {
    departments: mixSpans(from.departments, to.departments, t),
    parts: mixSpans(from.parts, to.parts, t),
    rings: Object.fromEntries(Object.entries(to.rings).map(([key, b]) => [key, mix(from.rings[key], b, t)])),
    scale: from.scale > 0 && to.scale > 0 ? mix(from.scale, to.scale, t) : to.scale,
    start: mix(from.start, to.start, t),
  };
}

/** A piece of a ring. */
export function arcPath(c, r0, r1, [a0, a1]) {
  const span = a1 - a0;
  if (span <= 0.001) return "M0 0";
  if (span >= 359.99) {
    const circle = (r, sweep) => `M${r2(c)} ${r2(c - r)}A${r2(r)} ${r2(r)} 0 1 ${sweep} ${r2(c)} ${r2(c + r)}A${r2(r)} ${r2(r)} 0 1 ${sweep} ${r2(c)} ${r2(c - r)}Z`;
    return circle(r1, 1) + circle(r0, 0);
  }
  const big = span > 180 ? 1 : 0;
  const [p0, p1, p2, p3] = [pointAt(c, r1, a0), pointAt(c, r1, a1), pointAt(c, r0, a1), pointAt(c, r0, a0)].map((p) => p.map(r2).join(" "));
  return `M${p0}A${r2(r1)} ${r2(r1)} 0 ${big} 1 ${p1}L${p2}A${r2(r0)} ${r2(r0)} 0 ${big} 0 ${p3}Z`;
}

/** A line for text to follow, turned round on the lower half so it never reads upside down. */
export function textArc(c, r, [a0, a1]) {
  const mid = turn((a0 + a1) / 2);
  const flip = mid > 95 && mid < 265;
  const [from, to] = (flip ? [a1, a0] : [a0, a1]).map((a) => pointAt(c, r, a).map(r2).join(" "));
  return `M${from}A${r2(r)} ${r2(r)} 0 ${a1 - a0 > 180 ? 1 : 0} ${flip ? 0 : 1} ${to}`;
}

/** How long a piece of a ring is, along the circle of radius `r`. */
export const arcLength = (r, [a0, a1]) => rad(a1 - a0) * r;

/** The angle to write at, turned so a number on the edge reads the right way up. */
export const uprightAngle = (a) => {
  const t = turn(a);
  return t > 90 && t < 270 ? t - 180 : t;
};

/** Round steps for the scale: about seven long marks with ten short ones between them. */
export function scaleSteps(whole) {
  const raw = whole / 6.5;
  if (!(raw > 0)) return null;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const major = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((v) => v >= raw);
  return { major, minor: major / 10 };
}

/** A number on the scale: 750, 2,000, 12.5k, 3M. */
export const scaleNumber = (v) => (v >= 1e6 ? `${Number((v / 1e6).toFixed(2))}M` : v >= 1e4 ? `${Number((v / 1e3).toFixed(1))}k` : Number(v.toFixed(2)).toLocaleString("en-PH"));

/** The marks of the scale: `short`, `half` and `long` as one path each, and the numbers of the long ones. */
export function scaleMarks(c, R, frame, whole) {
  const steps = scaleSteps(whole);
  if (!steps) return { short: "", half: "", long: "", numbers: [] };
  const marks = { short: "", half: "", long: "", numbers: [] };
  const count = Math.ceil(whole / steps.minor - 1e-6);
  for (let i = 1; i < count; i += 1) {
    const a = frame.start + ((i * steps.minor) / whole) * 360;
    const [kind, from] = i % 10 === 0 ? ["long", 0.846] : i % 5 === 0 ? ["half", 0.856] : ["short", 0.864];
    marks[kind] += `M${pointAt(c, R * from, a).map(r2).join(" ")}L${pointAt(c, R * 0.884, a).map(r2).join(" ")}`;
    // The last number would run into the zero.
    if (kind === "long" && a - frame.start < 347) marks.numbers.push({ value: i * steps.minor, angle: a, at: pointAt(c, R * 0.916, a).map(r2) });
  }
  return marks;
}

/** The fine waves in the centre, like the ones on a banknote. */
export function guilloche(c, r) {
  let d = "";
  for (let i = 0; i < 17; i += 1) {
    const base = r * (0.4 + i * 0.0345);
    for (let k = 0; k <= 240; k += 1) {
      const t = (k / 240) * Math.PI * 2;
      const rr = base + r * 0.0135 * Math.sin(t * 30 + (i * Math.PI) / 5.5);
      d += `${k ? "L" : "M"}${r2(c + rr * Math.cos(t))} ${r2(c + rr * Math.sin(t))}`;
    }
    d += "Z";
  }
  return d;
}

export const midAngle = ([a0, a1]) => (a0 + a1) / 2;

/** Whether a span's middle is on the right half of the dial. */
export const isOnRight = (span) => Math.sin(rad(midAngle(span))) >= 0;

/**
 * What is under a point, given from the dial's centre as shares of its radius: `{ type: "centre" }`,
 * `{ type: "department", key }`, `{ type: "part", id }`, or null. A thin part catches a little past its edges.
 */
export function dialHit(frame, x, y) {
  const r = Math.hypot(x, y);
  const a = turn((Math.atan2(x, -y) * 180) / Math.PI);
  const within = ([a0, a1], pad = 0) => a1 - a0 > 0.01 && turn(a - (a0 - pad)) <= a1 - a0 + pad * 2;
  if (r < frame.rings.well) return { type: "centre" };
  if (r >= frame.rings.d0 && r <= frame.rings.d1) {
    const hit = Object.entries(frame.departments).find(([, span]) => within(span));
    return hit ? { type: "department", key: hit[0] } : null;
  }
  if (r > frame.rings.d1 && r <= 0.9) {
    const spans = Object.entries(frame.parts);
    const away = ([, span]) => Math.abs(turn(midAngle(span) - a + 180) - 180);
    const [thin] = spans.filter(([, s]) => s[1] - s[0] < 5 && within(s, 1.2)).sort((m, n) => away(m) - away(n));
    const hit = thin ?? spans.find(([, span]) => within(span));
    return hit ? { type: "part", id: hit[0] } : null;
  }
  return null;
}

/**
 * Labels beside the dial, level with what they name and never on top of each other.
 * `items` carry a `span`; each comes back with `right`, `mid` and the `y` of its middle.
 */
export function placeLabels(items, { cy, R, top, bottom, gap }) {
  const placed = items.map((item) => ({ ...item, right: isOnRight(item.span), mid: midAngle(item.span), y: cy - (R + 8) * Math.cos(rad(midAngle(item.span))) }));
  for (const right of [true, false]) {
    const side = placed.filter((p) => p.right === right).sort((a, b) => a.y - b.y);
    let next = top;
    for (const p of side) {
      p.y = Math.max(p.y, next);
      next = p.y + gap;
    }
    let last = bottom;
    for (const p of side.reverse()) {
      p.y = Math.min(p.y, last);
      last = p.y - gap;
    }
  }
  return placed;
}

/**
 * A hairline from the dial to a figure beside it: out of its part, round the outside of the dial to the
 * height of the figure, then flat to it, so none crosses the dial.
 */
export function leaderPath({ cx, cy, R, from, angle, to: [ex, ey] }) {
  const right = ex > cx;
  const out = R + 7;
  const a = turn(angle);
  const at = (r, deg) => [cx + r * Math.sin(rad(deg)), cy - r * Math.cos(rad(deg))];
  const [x0, y0] = at(from, a);
  const [x1, y1] = at(out, a);
  const bend = ex + (right ? -16 : 16);
  // Straight to the figure when that does not cut back across the dial.
  const clear = (bend - x1) * Math.sin(rad(a)) - (ey - y1) * Math.cos(rad(a)) >= 0;
  let level = (Math.acos(Math.max(-1, Math.min(1, (cy - ey) / out))) * 180) / Math.PI;
  level = Math.max(9, Math.min(171, level));
  if (!right) level = 360 - level;
  if (clear) level = a;
  const sweep = turn(level - a + 180) - 180 > 0 ? 1 : 0;
  const [x2, y2] = at(out, level);
  const knee = right ? Math.max(bend, Math.min(ex, x2 + 4)) : Math.min(bend, Math.max(ex, x2 - 4));
  return { dot: [r2(x0), r2(y0)], d: `M${r2(x0)} ${r2(y0)}L${r2(x1)} ${r2(y1)}A${r2(out)} ${r2(out)} 0 0 ${sweep} ${r2(x2)} ${r2(y2)}L${r2(knee)} ${r2(ey)}H${r2(ex)}` };
}
