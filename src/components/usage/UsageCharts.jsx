// The Usage tab's charts. One accent (Radix blue-9) for data, a mauve gray for "nobody", text in the text
// tokens, never the series colour. Ranked lists are plain rows (a name, a bar, a figure); time and
// distributions are Recharts. Every chart has a hover tip, and every number it shows is also in a table.
import { useId } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { format } from "date-fns";
import { Tooltip } from "@/components/ui/Tooltip";
import { parseManilaDate } from "@/lib/manilaDate";
import { formatCount, formatOneDecimal, formatPercent } from "@/lib/usageStats";

const ACCENT = "var(--blue-9)";
const ACCENT_TRACK = "var(--blue-3)";
const NOBODY = "var(--mauve-9)";
const GRID = "var(--color-border)";
const AXIS_TEXT = { fontSize: 11, fill: "var(--color-muted-foreground)" };
const SURFACE = "var(--color-card)";


const shortDay = (day) => format(parseManilaDate(day), "MMM d");
const longDay = (day) => format(parseManilaDate(day), "EEE, MMM d, yyyy");
const plural = (n, one, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

function TipBox({ children }) {
  return (
    <div className="min-w-36 max-w-64 rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground shadow-md">
      {children}
    </div>
  );
}

/** Recharts' tooltip, drawn in our card style. Recharts passes `active` and `payload`; `render` gets the hovered row. */
function ChartTip({ active, payload, render }) {
  if (!active || !payload?.length) return null;
  return <TipBox>{render(payload[0].payload)}</TipBox>;
}

const CHART_MARGIN = { top: 16, right: 8, left: 0, bottom: 0 };

function ChartFrame({ height = 240, label, children }) {
  return (
    <div role="img" aria-label={label} className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%" minWidth={100} initialDimension={{ width: 600, height }}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Daily active people (DAU) over the range, with the range's average as a dashed line. The tip names
 * who came that day (the first six, then how many more).
 */
export function DailyActiveChart({ daily, average, nameOf, what = "active", height = 240 }) {
  const gradientId = useId().replace(/:/g, "");
  const renderTip = (d) => {
    const names = d.personIds.map(nameOf).sort((a, b) => a.localeCompare(b));
    return (
      <>
        <p className="font-semibold">{longDay(d.day)}</p>
        <p className="mt-0.5 tabular-nums">{plural(d.people, "person", "people")} {what}</p>
        {names.length > 0 && (
          <p className="mt-1 text-muted-foreground">
            {names.slice(0, 6).join(", ")}
            {names.length > 6 ? ` and ${names.length - 6} more` : ""}
          </p>
        )}
      </>
    );
  };
  return (
    <ChartFrame height={height} label={`People ${what} per day.${average > 0 ? ` Average ${formatOneDecimal(average)} a day.` : ""}`}>
      <AreaChart data={daily} margin={{ ...CHART_MARGIN, right: average > 0 ? 84 : CHART_MARGIN.right }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={ACCENT} stopOpacity={0.16} />
            <stop offset="100%" stopColor={ACCENT} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis
          dataKey="day"
          tickFormatter={shortDay}
          tickLine={false}
          axisLine={false}
          tick={AXIS_TEXT}
          minTickGap={28}
          interval="preserveStartEnd"
        />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={AXIS_TEXT} width={32} />
        <ChartTooltip content={<ChartTip render={renderTip} />} cursor={{ stroke: GRID, strokeWidth: 1 }} />
        {average > 0 && (
          <ReferenceLine
            y={average}
            stroke="var(--color-muted-foreground)"
            strokeWidth={1.5}
            strokeDasharray="6 4"
            ifOverflow="extendDomain"
            label={{ value: `Average ${formatOneDecimal(average)}`, position: "right", ...AXIS_TEXT }}
          />
        )}
        <Area
          type="linear"
          dataKey="people"
          name="Active people"
          stroke={ACCENT}
          strokeWidth={2}
          fill={`url(#${gradientId})`}
          dot={daily.length <= 14 ? { r: 3, fill: ACCENT, stroke: SURFACE, strokeWidth: 2 } : false}
          activeDot={{ r: 5, fill: ACCENT, stroke: SURFACE, strokeWidth: 2 }}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartFrame>
  );
}

/** Average active people per weekday, Monday first. The busiest weekday carries its number. */
export function WeekdayChart({ weekdays, height = 220 }) {
  const busiest = weekdays.reduce((best, w) => (w.average != null && (!best || w.average > best.average) ? w : best), null);
  const data = weekdays.map((w) => ({ ...w, value: w.average ?? 0, peak: busiest && w.weekday === busiest.weekday }));
  const renderTip = (w) => (
    <>
      <p className="font-semibold">{w.weekday}</p>
      <p className="mt-0.5 tabular-nums">
        {w.days ? `${formatOneDecimal(w.average)} people on average` : "Not in this range"}
      </p>
      {w.days > 0 && <p className="text-muted-foreground">Over {plural(w.days, "day")}</p>}
    </>
  );
  return (
    <ChartFrame
      height={height}
      label={busiest ? `Average active people by weekday. Busiest is ${busiest.weekday}.` : "Average active people by weekday."}
    >
      <BarChart data={data} margin={CHART_MARGIN} barCategoryGap="28%">
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="weekday" tickLine={false} axisLine={false} tick={AXIS_TEXT} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={AXIS_TEXT} width={32} />
        <ChartTooltip content={<ChartTip render={renderTip} />} cursor={{ fill: "var(--color-muted)", opacity: 0.5 }} />
        <Bar dataKey="value" name="Average active people" fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false}>
          <LabelList
            dataKey="value"
            position="top"
            content={({ x, y, width, value, index }) =>
              data[index]?.peak ? (
                <text x={x + width / 2} y={y - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--color-foreground)">
                  {formatOneDecimal(value)}
                </text>
              ) : null
            }
          />
        </Bar>
      </BarChart>
    </ChartFrame>
  );
}

/** People per bucket of days active. "Not active" is gray; every column carries its count, so there is no y axis. */
export function EngagementChart({ buckets, height = 220 }) {
  const renderTip = (b) => (
    <>
      <p className="font-semibold">{b.min === 0 ? "No visit in this range" : `Came on ${b.label}`}</p>
      <p className="mt-0.5 tabular-nums">{plural(b.people, "person", "people")}</p>
    </>
  );
  return (
    <ChartFrame
      height={height}
      label={`People by days active: ${buckets.map((b) => `${b.label} ${b.people}`).join(", ")}.`}
    >
      <BarChart data={buckets} margin={{ ...CHART_MARGIN, top: 20 }} barCategoryGap="24%">
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={AXIS_TEXT} interval={0} />
        <YAxis hide allowDecimals={false} />
        <ChartTooltip content={<ChartTip render={renderTip} />} cursor={{ fill: "var(--color-muted)", opacity: 0.5 }} />
        <Bar dataKey="people" name="People" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false}>
          {buckets.map((b) => (
            <Cell key={b.key} fill={b.min === 0 ? NOBODY : ACCENT} />
          ))}
          <LabelList dataKey="people" position="top" fontSize={11} fontWeight={600} fill="var(--color-foreground)" />
        </Bar>
      </BarChart>
    </ChartFrame>
  );
}

/** Total actions per day; the tip breaks the day down by module. */
export function DailyActionsChart({ daily, height = 240 }) {
  const renderTip = (d) => {
    const parts = Object.entries(d.byModule).sort((a, b) => b[1] - a[1]);
    return (
      <>
        <p className="font-semibold">{longDay(d.day)}</p>
        <p className="mt-0.5 tabular-nums">{plural(d.actions, "action")}</p>
        {parts.length > 0 && (
          <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-3 text-muted-foreground">
            {parts.map(([module, n]) => (
              <div key={module} className="contents">
                <dt>{module}</dt>
                <dd className="text-right tabular-nums">{formatCount(n)}</dd>
              </div>
            ))}
          </dl>
        )}
      </>
    );
  };
  return (
    <ChartFrame height={height} label="Actions per day, all modules together.">
      <BarChart data={daily} margin={CHART_MARGIN} barCategoryGap={daily.length > 45 ? 1 : "20%"}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis
          dataKey="day"
          tickFormatter={shortDay}
          tickLine={false}
          axisLine={false}
          tick={AXIS_TEXT}
          minTickGap={28}
          interval="preserveStartEnd"
        />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={AXIS_TEXT} width={40} tickFormatter={formatCount} />
        <ChartTooltip content={<ChartTip render={renderTip} />} cursor={{ fill: "var(--color-muted)", opacity: 0.5 }} />
        <Bar dataKey="actions" name="Actions" fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
      </BarChart>
    </ChartFrame>
  );
}

/**
 * A ranked list: a name, a bar and a figure per row, largest first, bars on one baseline. `tip(row)` is
 * what hovering a row says.
 */
export function RankedBars({ rows, label, value, figure, tip, emptyText = "Nothing yet." }) {
  const max = Math.max(0, ...rows.map(value));
  if (rows.length === 0) return <p className="py-6 text-sm text-muted-foreground">{emptyText}</p>;
  return (
    <ol className="space-y-1">
      {rows.map((row, i) => {
        const n = value(row);
        const width = max > 0 ? Math.max(n > 0 ? 2 : 0, (n / max) * 100) : 0;
        const line = (
          <li key={label(row)} className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_3.5rem] items-center gap-3 rounded-md px-1 py-1.5 hover:bg-muted/60">
            <span className="flex min-w-0 items-baseline gap-2 text-sm">
              <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="truncate font-medium text-foreground">{label(row)}</span>
            </span>
            <span className="h-3 w-full" aria-hidden>
              <span className="block h-full rounded-r-[4px]" style={{ width: `${width}%`, background: ACCENT }} />
            </span>
            <span className="text-right text-sm font-semibold tabular-nums text-foreground">{figure ? figure(row) : formatCount(n)}</span>
          </li>
        );
        return tip ? (
          <Tooltip key={label(row)} content={tip(row)} side="top" align="start" delay={150}>
            {line}
          </Tooltip>
        ) : (
          line
        );
      })}
    </ol>
  );
}

/** A share per row, as a bar on a lighter track of the same blue. Rows: `{ key, label, share, note, tip }`. */
export function Meters({ rows }) {
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.key}>
          <Tooltip content={r.tip} side="top" align="start" delay={150}>
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="truncate font-medium text-foreground">{r.label}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  <span className="font-semibold text-foreground">{formatPercent(r.share)}</span> · {r.note}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: ACCENT_TRACK }} aria-hidden>
                <div className="h-full rounded-full" style={{ width: `${r.share * 100}%`, background: ACCENT }} />
              </div>
            </div>
          </Tooltip>
        </li>
      ))}
    </ul>
  );
}

/** One row per department: its active share, and "5 of 8". */
export function AdoptionMeters({ rows }) {
  if (rows.length === 0) return <p className="py-6 text-sm text-muted-foreground">No people to show.</p>;
  return (
    <Meters
      rows={rows.map((r) => ({
        key: r.department,
        label: r.department,
        share: r.share,
        note: `${r.active} of ${r.total}`,
        tip: `${r.department}: ${r.active} of ${plural(r.total, "person", "people")} opened the app (${formatPercent(r.share)}), ${plural(r.visits, "visit")}`,
      }))}
    />
  );
}

/** Who was still watching at each tenth of a reel. Every column carries its share, so there is no y axis. */
export function RetentionChart({ tenths, seconds, height = 220 }) {
  const at = (tenth) => `${Math.round((tenth / tenths.length) * seconds)}s`;
  const data = tenths.map((t) => ({ ...t, at: at(t.tenth), percent: Math.round(t.share * 100) }));
  const renderTip = (t) => (
    <>
      <p className="font-semibold">
        From {at(t.tenth)} to {at(t.tenth + 1)}
      </p>
      <p className="mt-0.5 tabular-nums">
        {plural(t.people, "person", "people")} watching ({t.percent}%)
      </p>
    </>
  );
  return (
    <ChartFrame height={height} label={`Still watching: ${data.map((t) => `${t.at} ${t.percent}%`).join(", ")}.`}>
      <BarChart data={data} margin={{ ...CHART_MARGIN, top: 20 }} barCategoryGap="12%">
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="at" tickLine={false} axisLine={false} tick={AXIS_TEXT} interval={0} />
        <YAxis hide domain={[0, 100]} />
        <ChartTooltip content={<ChartTip render={renderTip} />} cursor={{ fill: "var(--color-muted)", opacity: 0.5 }} />
        <Bar dataKey="percent" name="Still watching" fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={56} isAnimationActive={false}>
          <LabelList dataKey="percent" position="top" formatter={(n) => `${n}%`} fontSize={11} fontWeight={600} fill="var(--color-foreground)" />
        </Bar>
      </BarChart>
    </ChartFrame>
  );
}
