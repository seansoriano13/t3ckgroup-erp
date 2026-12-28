import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { addDays, differenceInCalendarDays } from "date-fns";
import { ArrowDownRight, ArrowUpRight, Info, Users } from "lucide-react";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import ReportFigure from "@/components/ui/ReportFigure";
import { Tooltip } from "@/components/ui/Tooltip";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SortHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useTableSort } from "@/hooks/useTableSort";
import { usageService } from "@/services/usageService";
import { formatWhen } from "@/lib/activityLog";
import { formatManilaDate, manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate";
import {
  formatCount,
  formatOneDecimal,
  formatPercent,
  percentChange,
  previousRange,
  previousRangeIsKept,
  rangeLength,
  summarizeModuleActions,
  summarizeUsage,
} from "@/lib/usageStats";
import {
  AdoptionMeters,
  DailyActionsChart,
  DailyActiveChart,
  EngagementChart,
  RankedBars,
  WeekdayChart,
} from "./UsageCharts";

// The longest range is 90 days: what the database keeps, and what usage_overview accepts.
const USAGE_RANGES = [
  { value: "7", label: "Last 7 days" },
  { value: "14", label: "Last 14 days" },
  { value: "30", label: "Last 30 days" },
  { value: "60", label: "Last 60 days" },
  { value: "90", label: "Last 90 days" },
];

/** The first and last Manila day (`YYYY-MM-DD`) of "the last N days", today included. */
function usageRange(days, now = new Date()) {
  const to = manilaToday(now);
  const from = manilaDate(addDays(parseManilaDate(to), -(Number(days) - 1)));
  return { from, to };
}

const CUSTOM = "custom";
const MAX_DAYS = 90;
const TOP_PAGES = 10;

/** Why a picked range cannot be read, in a sentence, or "" when it can. `today` is the Manila day (`YYYY-MM-DD`). */
function usageRangeProblem({ from, to }, today = manilaToday()) {
  if (!from || !to) return "Pick both a first and a last day.";
  if (to > today || from > today) return "Future days cannot be picked. The last day is today.";
  if (to < from) return "The first day must be on or before the last day.";
  if (differenceInCalendarDays(parseManilaDate(to), parseManilaDate(from)) + 1 > MAX_DAYS) {
    return `Pick up to ${MAX_DAYS} days. This range is longer.`;
  }
  return "";
}

const NUM = "text-right tabular-nums";
const dayLabel = (day) => formatManilaDate(parseManilaDate(day));

// ── Shared bits ───────────────────────────────────────────────────────────────

/** A "Show table" / "Hide table" switch under a chart: the chart's numbers as rows. */
function TableToggle({ open, onToggle, show = "Show table", hide = "Hide table", controls }) {
  return (
    <Button variant="outline" size="sm" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {open ? hide : show}
    </Button>
  );
}

/**
 * The change against the same number of days before, as an arrow and a percentage (or points, for a
 * share). Up is green and down is amber: more use is good. Nothing when there is nothing to compare with.
 */
function Delta({ current, previous, comparison, asPoints = false }) {
  if (!comparison) return null;
  let text;
  let dir;
  if (asPoints) {
    if (previous == null || !Number.isFinite(previous) || previous === 0) return null;
    const pts = Math.round((current - previous) * 100);
    dir = Math.sign(pts);
    text = `${Math.abs(pts)} pts`;
  } else {
    const change = percentChange(current, previous);
    if (change == null) return null;
    const pct = Math.round(change * 100);
    dir = Math.sign(pct);
    text = `${Math.abs(pct)}%`;
  }
  const Icon = dir > 0 ? ArrowUpRight : dir < 0 ? ArrowDownRight : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span className={`inline-flex items-center font-semibold ${dir > 0 ? "text-green-11" : dir < 0 ? "text-amber-11" : "text-muted-foreground"}`}>
        {Icon && <Icon aria-hidden className="size-3" />}
        {dir === 0 ? "No change" : `${dir > 0 ? "Up" : "Down"} ${text}`}
      </span>
      <span>vs {comparison}</span>
    </span>
  );
}

const DEFINITIONS = [
  ["Active people", "different people who opened any page at least once in the range"],
  ["Daily average", "active people per day, averaged over every day of the range (DAU)"],
  ["Weekly active", "different people in the range's last 7 days (WAU)"],
  ["Stickiness", "daily average ÷ active people: on a usual day, the share of the range's users who came back"],
  ["Page visits", "times a page was opened; a page opened again later counts again"],
];

function HowCounted() {
  return (
    <Tooltip
      side="bottom"
      align="end"
      className="max-w-[340px] font-normal"
      content={
        <dl className="space-y-1.5">
          {DEFINITIONS.map(([term, text]) => (
            <div key={term}>
              <dt className="font-bold">{term}</dt>
              <dd className="opacity-80">{text}</dd>
            </div>
          ))}
        </dl>
      }
    >
      <Button variant="ghost" size="sm" className="text-muted-foreground">
        <Info aria-hidden />
        How these are counted
      </Button>
    </Tooltip>
  );
}

// ── Sections ──────────────────────────────────────────────────────────────────

function Headline({ summary, previous, comparison, nameOf }) {
  const s = summary;
  const p = previous;
  const stats = [
    {
      label: "Daily average",
      value: formatOneDecimal(s.avgDaily),
      sub: <Delta current={s.avgDaily} previous={p?.avgDaily} comparison={comparison} />,
    },
    s.weeklyActive != null && {
      label: "Weekly active",
      value: formatCount(s.weeklyActive),
      sub: <Delta current={s.weeklyActive} previous={p?.weeklyActive} comparison={comparison} />,
    },
    {
      label: "Stickiness",
      value: formatPercent(s.stickiness),
      sub: <Delta current={s.stickiness} previous={p?.stickiness} comparison={comparison} asPoints />,
    },
    {
      label: "Page visits",
      value: formatCount(s.totalVisits),
      sub: <Delta current={s.totalVisits} previous={p?.totalVisits} comparison={comparison} />,
    },
    {
      label: "Visits per person",
      value: formatOneDecimal(s.visitsPerPerson),
      sub: <Delta current={s.visitsPerPerson} previous={p?.visitsPerPerson} comparison={comparison} />,
    },
    {
      label: "Not active",
      value: formatCount(s.inactivePeople),
      tone: "attention",
      sub: `of ${formatCount(s.totalPeople)} people`,
    },
  ].filter(Boolean);

  return (
    <section className="space-y-4">
      <SectionHeader
        title="Overview"
        description={s.peak ? `Busiest day: ${dayLabel(s.peak.day)}, ${s.peak.people} ${s.peak.people === 1 ? "person" : "people"}.` : "No one opened the app in this range."}
      >
        <HowCounted />
      </SectionHeader>
      <ReportFigure
        label="Active people"
        figure={formatCount(s.activePeople)}
        note={
          <span className="flex flex-col gap-0.5">
            <span>
              {formatPercent(s.adoption)} of {formatCount(s.totalPeople)} people opened the app
            </span>
            <Delta current={s.activePeople} previous={p?.activePeople} comparison={comparison} />
          </span>
        }
        stats={stats}
        chart={
          <div>
            <h3 className="text-sm font-semibold text-foreground">Daily active people</h3>
            <p className="mb-3 mt-0.5 text-sm text-muted-foreground">Hover a day to see who came.</p>
            <DailyActiveChart daily={s.daily} average={s.avgDaily} nameOf={nameOf} height={260} />
          </div>
        }
      />
    </section>
  );
}

function MostUsedPagesSection({ overview }) {
  const [open, setOpen] = useState(false);
  const pages = overview.pages;
  const top = pages.slice(0, TOP_PAGES);
  return (
    <section className="space-y-3">
      <SectionHeader title="Most used pages" description={`The top ${Math.min(TOP_PAGES, pages.length) || TOP_PAGES} pages by visits. Hover a page for how many people opened it.`} />
      {pages.length === 0 ? (
        <EmptyState icon={Users} title="No visits yet" description="No page visits in this range." />
      ) : (
        <>
          <RankedBars
            rows={top}
            label={(p) => p.page}
            value={(p) => p.visits}
            tip={(p) => `${p.page}: ${formatCount(p.visits)} visits by ${p.people} ${p.people === 1 ? "person" : "people"}`}
          />
          <TableToggle
            open={open}
            onToggle={() => setOpen((v) => !v)}
            show={`Show all ${pages.length} pages as a table`}
            hide="Hide the table"
            controls="usage-pages-table"
          />
          {open && (
            <div id="usage-pages-table">
              <Table tableId="usage-pages" scrollCue stackOnPhone>
                <TableHeader>
                  <TableRow>
                    <TableHead id="page" phone="title">Page</TableHead>
                    <TableHead id="visits" phone="meta" className={NUM}>Visits</TableHead>
                    <TableHead id="people" phone="meta" className={NUM}>People</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pages.map((p) => (
                    <TableRow key={p.page}>
                      <TableCell className="text-sm font-semibold">{p.page}</TableCell>
                      <TableCell className={`${NUM} text-sm`}>{formatCount(p.visits)}</TableCell>
                      <TableCell className={`${NUM} text-sm`}>{p.people}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function WeekdaySection({ summary }) {
  return (
    <section className="space-y-3">
      <SectionHeader title="Busiest days of the week" description="Average active people on each weekday in the range." />
      <WeekdayChart weekdays={summary.weekdays} />
    </section>
  );
}

function DepartmentSection({ summary }) {
  return (
    <section className="space-y-3">
      <SectionHeader title="Use by department" description="The share of each department that opened the app in the range." />
      <AdoptionMeters rows={summary.departments} />
    </section>
  );
}

function EngagementSection({ summary, range }) {
  return (
    <section className="space-y-3">
      <SectionHeader
        title="How often people came"
        description={`People by the number of days they opened the app, out of ${rangeLength(range)}.`}
      />
      <EngagementChart buckets={summary.engagement} />
    </section>
  );
}

function ModuleActionsSection({ range }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["usageModuleActions", range.from, range.to],
    queryFn: () => usageService.getModuleActions(range),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const summary = useMemo(() => (data ? summarizeModuleActions(data, range) : null), [data, range]);
  const days = useMemo(() => (summary ? [...summary.daily].reverse() : []), [summary]);

  return (
    <section className="space-y-3">
      <SectionHeader
        title="Actions per module"
        description="Rows each module's activity logs gained in the range. A day is a Manila day."
        rangeLabel={summary ? `${formatCount(summary.total)} in all` : undefined}
      />
      {isLoading ? (
        <PageLoading label="actions per module" />
      ) : isError || !summary ? (
        <QueryError title="Could not load actions per module" onRetry={refetch} />
      ) : (
        <>
          <div className="grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div>
              <h3 className="mb-3 text-sm font-semibold text-foreground">By module</h3>
              <RankedBars
                rows={summary.byModule}
                label={(m) => m.module}
                value={(m) => m.total}
                tip={(m) =>
                  m.total
                    ? `${m.module}: ${formatCount(m.total)} actions, ${formatPercent(summary.total ? m.total / summary.total : 0)} of all`
                    : `${m.module}: No actions`
                }
              />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-semibold text-foreground">By day</h3>
              <DailyActionsChart daily={summary.daily} />
            </div>
          </div>
          <TableToggle
            open={open}
            onToggle={() => setOpen((v) => !v)}
            show="Show every day as a table"
            hide="Hide the table"
            controls="usage-module-actions-table"
          />
          {open && (
            <div id="usage-module-actions-table">
              <Table tableId="usage-module-actions-days" scrollCue>
                <TableHeader>
                  <TableRow>
                    <TableHead id="day">Day</TableHead>
                    {summary.modules.map((m) => (
                      <TableHead key={m} id={`m-${m.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} className={NUM}>{m}</TableHead>
                    ))}
                    <TableHead id="total" className={NUM}>Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {days.map((d) => (
                    <TableRow key={d.day}>
                      <TableCell className="whitespace-nowrap text-sm font-semibold">{dayLabel(d.day)}</TableCell>
                      {summary.modules.map((m) => (
                        <TableCell key={m} className={`${NUM} text-sm ${d.byModule[m] ? "" : "text-muted-foreground"}`}>
                          {d.byModule[m] ?? 0}
                        </TableCell>
                      ))}
                      <TableCell className={`${NUM} text-sm font-semibold`}>{d.actions}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

const PEOPLE_SORT = {
  person: (p) => p.name || "",
  department: (p) => p.department || "",
  days: (p) => Number(p.days) || 0,
  visits: (p) => Number(p.visits) || 0,
  last: (p) => (p.last_online ? new Date(p.last_online) : null),
};

function PeopleSection({ overview, range }) {
  const length = rangeLength(range);
  const { sorted, sort, toggle } = useTableSort(overview.people, PEOPLE_SORT);
  return (
    <section className="space-y-3">
      <SectionHeader
        title="Who used the app"
        description="Everyone, most recently online first. Click a heading to sort. Days and visits count in the range."
      />
      <Table tableId="usage-people" scrollCue stackOnPhone>
        <TableHeader>
          <TableRow>
            <SortHead id="person" phone="title" sortKey="person" sort={sort} onSort={toggle}>Person</SortHead>
            <SortHead id="department" phone="hide" sortKey="department" sort={sort} onSort={toggle}>Department</SortHead>
            <SortHead id="days" phone="meta" sortKey="days" sort={sort} onSort={toggle} className={NUM}>Days active</SortHead>
            <SortHead id="visits" phone="meta" sortKey="visits" sort={sort} onSort={toggle} className={NUM}>Visits in range</SortHead>
            <SortHead id="last" phone="meta" sortKey="last" sort={sort} onSort={toggle}>Last online</SortHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((p) => {
            const days = Number(p.days) || 0;
            return (
              <TableRow key={p.id}>
                <TableCell className="text-sm font-semibold">
                  {p.name || "Unnamed"}
                  {/* A phone card holds three lines under the name, so the department sits beside it there. */}
                  <span className="text-xs font-normal text-muted-foreground md:hidden"> · {p.department || "No department"}</span>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{p.department || "None"}</TableCell>
                <TableCell className={`${NUM} text-sm`}>
                  <span className="inline-flex items-center justify-end gap-2">
                    <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-blue-3 md:block" aria-hidden>
                      <span className="block h-full rounded-full bg-blue-9" style={{ width: `${Math.min(100, (days / length) * 100)}%` }} />
                    </span>
                    <span className={days ? "" : "text-muted-foreground"}>{days}</span>
                  </span>
                </TableCell>
                <TableCell className={`${NUM} text-sm ${p.visits ? "" : "text-muted-foreground"}`}>{formatCount(p.visits)}</TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {p.last_online ? formatWhen(p.last_online) : "No visits in the last 90 days"}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function ActivePeopleSection({ overview, nameOf }) {
  const [shown, setShown] = useState(false);
  const days = useMemo(() => [...overview.days].reverse(), [overview.days]);
  const [open, setOpen] = useState(() => new Set());
  const toggle = (day) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(day)) next.delete(day);
      else next.add(day);
      return next;
    });
  return (
    <section className="space-y-3">
      <SectionHeader title="Active people per day" description="Who opened the app each day, newest first. The table behind the daily chart.">
        <TableToggle
          open={shown}
          onToggle={() => setShown((v) => !v)}
          show="Show the daily list"
          hide="Hide the daily list"
          controls="usage-active-days-table"
        />
      </SectionHeader>
      {shown && (
        <div id="usage-active-days-table">
          <Table tableId="usage-active-days" scrollCue stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead id="day" phone="title">Day</TableHead>
                <TableHead id="people" phone="meta" className={NUM}>People</TableHead>
                <TableHead id="who" phone="meta">Who</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map((d) => {
                const names = (d.person_ids ?? []).map(nameOf).sort((a, b) => a.localeCompare(b));
                const isOpen = open.has(d.day);
                const label = dayLabel(d.day);
                return (
                  <TableRow key={d.day}>
                    <TableCell className="whitespace-nowrap text-sm font-semibold">{label}</TableCell>
                    <TableCell className={`${NUM} text-sm`}>{d.people}</TableCell>
                    <TableCell className="max-w-xl text-xs text-muted-foreground">
                      {names.length === 0 ? (
                        "No one"
                      ) : (
                        <div className="flex min-w-0 flex-col items-start gap-1">
                          <span className={isOpen ? "whitespace-normal break-words" : "line-clamp-1"}>{names.join(", ")}</span>
                          <Button
                            variant="link"
                            size="xs"
                            className="h-auto p-0"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} everyone active on ${label}`}
                            onClick={() => toggle(d.day)}
                          >
                            {isOpen ? "Hide names" : names.length > 1 ? `Show all ${names.length} names` : "Show name"}
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

// ── The tab ───────────────────────────────────────────────────────────────────

/**
 * The Usage tab of the Activity Log (Super Admin only): headline numbers with the change against the
 * days before, then charts, then the tables behind them. Reads when it opens and when the range changes.
 */
export default function UsageTab() {
  const [preset, setPreset] = useState("30");
  // What the date boxes show, and the last range that was valid (what the page reads for).
  const [draft, setDraft] = useState(() => usageRange("30"));
  const [applied, setApplied] = useState(draft);
  const today = manilaToday();
  const problem = usageRangeProblem(draft, today);
  const range = applied;

  const pickPreset = (value) => {
    if (value === CUSTOM) return setPreset(CUSTOM);
    const next = usageRange(value);
    setPreset(value);
    setDraft(next);
    setApplied(next);
  };
  const pickDate = (edge, value) => {
    const next = { ...draft, [edge]: value };
    setPreset(CUSTOM);
    setDraft(next);
    if (!usageRangeProblem(next, today)) setApplied(next);
  };

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["usageOverview", range.from, range.to],
    queryFn: () => usageService.getUsageOverview(range),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  // The same number of days just before, for the "Up 12%" lines. Only while the database still keeps
  // every one of those days; older ones are deleted and would show a fall that never happened.
  const prev = useMemo(() => previousRange(range), [range]);
  const canCompare = previousRangeIsKept(range, today);
  const { data: prevData } = useQuery({
    queryKey: ["usageOverview", prev.from, prev.to],
    queryFn: () => usageService.getUsageOverview(prev),
    enabled: canCompare && !!data,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const summary = useMemo(() => (data ? summarizeUsage(data, range) : null), [data, range]);
  const previous = useMemo(() => (canCompare && prevData ? summarizeUsage(prevData, prev) : null), [canCompare, prevData, prev]);
  const comparison = previous ? `the ${rangeLength(range)} days before` : null;

  const nameOf = useMemo(() => {
    const names = new Map((data?.people ?? []).map((p) => [p.id, p.name || "Unnamed"]));
    return (id) => names.get(id) ?? "Former employee";
  }, [data]);

  return (
    <div className="space-y-10">
      <div className="space-y-2">
        <div className="flex flex-wrap items-end gap-3">
          <FilterSelect
            options={[...USAGE_RANGES, { value: CUSTOM, label: "Custom range" }]}
            value={preset}
            onChange={pickPreset}
            label="Date range"
            allValue="30"
            wrapperClassName="w-48"
          />
          <Input
            type="date"
            label="From"
            value={draft.from}
            max={today}
            aria-invalid={problem ? true : undefined}
            containerClassName="w-44"
            aria-describedby={problem ? "usage-range-problem" : undefined}
            onChange={(e) => pickDate("from", e.target.value)}
          />
          <Input
            type="date"
            label="To"
            value={draft.to}
            max={today}
            aria-invalid={problem ? true : undefined}
            containerClassName="w-44"
            aria-describedby={problem ? "usage-range-problem" : undefined}
            onChange={(e) => pickDate("to", e.target.value)}
          />
        </div>
        {problem ? (
          <p id="usage-range-problem" role="alert" className="text-sm text-destructive">
            {problem} Showing {dayLabel(range.from)} to {dayLabel(range.to)} until it is fixed.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {dayLabel(range.from)} to {dayLabel(range.to)}. Up to {MAX_DAYS} days.
            {!canCompare && " Too far back to compare with the days before: the app keeps 90 days."}
          </p>
        )}
      </div>
      {isLoading ? (
        <PageLoading label="usage" />
      ) : isError || !data || !summary ? (
        <QueryError title="Could not load usage" onRetry={refetch} />
      ) : (
        <>
          <Headline summary={summary} previous={previous} comparison={comparison} nameOf={nameOf} />
          <div className="grid gap-10 lg:grid-cols-2">
            <MostUsedPagesSection overview={data} />
            <WeekdaySection summary={summary} />
          </div>
          <div className="grid gap-10 lg:grid-cols-2">
            <DepartmentSection summary={summary} />
            <EngagementSection summary={summary} range={range} />
          </div>
          <ModuleActionsSection range={range} />
          <PeopleSection overview={data} range={range} />
          <ActivePeopleSection overview={data} nameOf={nameOf} />
        </>
      )}
    </div>
  );
}
