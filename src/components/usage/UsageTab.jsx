import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { addDays } from "date-fns";
import { Users } from "lucide-react";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usageService } from "@/services/usageService";
import { formatWhen } from "@/lib/activityLog";
import { formatManilaDate, manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate";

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

const NUM = "text-right tabular-nums";

function ActivePeopleSection({ overview, nameOf }) {
  const days = [...overview.days].reverse();
  return (
    <section className="space-y-3">
      <SectionHeader title="Active people per day" description="Who opened the app each day, newest first." />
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
            return (
              <TableRow key={d.day}>
                <TableCell className="whitespace-nowrap text-sm font-semibold">{formatManilaDate(parseManilaDate(d.day))}</TableCell>
                <TableCell className={`${NUM} text-sm`}>{d.people}</TableCell>
                <TableCell className="max-w-xl text-xs text-muted-foreground">
                  <span className="line-clamp-1" title={names.join(", ")}>
                    {names.length ? names.join(", ") : "No one"}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function MostUsedPagesSection({ overview }) {
  return (
    <section className="space-y-3">
      <SectionHeader title="Most used pages" description="Pages by visits in the range, with how many people opened them." />
      {overview.pages.length === 0 ? (
        <EmptyState icon={Users} title="No visits yet" description="No page visits in this range." />
      ) : (
        <Table tableId="usage-pages" scrollCue stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead id="page" phone="title">Page</TableHead>
              <TableHead id="visits" phone="meta" className={NUM}>Visits</TableHead>
              <TableHead id="people" phone="meta" className={NUM}>People</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {overview.pages.map((p) => (
              <TableRow key={p.page}>
                <TableCell className="text-sm font-semibold">{p.page}</TableCell>
                <TableCell className={`${NUM} text-sm`}>{p.visits}</TableCell>
                <TableCell className={`${NUM} text-sm`}>{p.people}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

function LastOnlineSection({ overview }) {
  return (
    <section className="space-y-3">
      <SectionHeader title="Last time online" description="Everyone, most recent first. Visits are counted in the range." />
      <Table tableId="usage-people" scrollCue stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead id="person" phone="title">Person</TableHead>
            <TableHead id="department" phone="meta">Department</TableHead>
            <TableHead id="last" phone="meta">Last online</TableHead>
            <TableHead id="visits" phone="meta" className={NUM}>Visits in range</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {overview.people.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="text-sm font-semibold">{p.name || "Unnamed"}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{p.department || "None"}</TableCell>
              <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                {p.last_online ? formatWhen(p.last_online) : "No visits in the last 90 days"}
              </TableCell>
              <TableCell className={`${NUM} text-sm`}>{p.visits}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// Each section reads from the one overview. "Actions per module" (#1611) adds its own entry here,
// with its own read, without touching the others.
const USAGE_SECTIONS = [
  { key: "active", Component: ActivePeopleSection },
  { key: "pages", Component: MostUsedPagesSection },
  { key: "people", Component: LastOnlineSection },
];

/** The Usage tab of the Activity Log (Super Admin only). Reads when it opens and when the range changes. */
export default function UsageTab() {
  const [days, setDays] = useState("30");
  const range = useMemo(() => usageRange(days), [days]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["usageOverview", range.from, range.to],
    queryFn: () => usageService.getUsageOverview(range),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const nameOf = useMemo(() => {
    const names = new Map((data?.people ?? []).map((p) => [p.id, p.name || "Unnamed"]));
    return (id) => names.get(id) ?? "Former employee";
  }, [data]);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3">
        <FilterSelect
          options={USAGE_RANGES}
          value={days}
          onChange={setDays}
          label="Date range"
          allValue="30"
          wrapperClassName="w-48"
        />
        <p className="text-sm text-muted-foreground">
          {formatManilaDate(parseManilaDate(range.from))} to {formatManilaDate(parseManilaDate(range.to))}
        </p>
      </div>
      {isLoading ? (
        <PageLoading label="usage" />
      ) : isError || !data ? (
        <QueryError title="Could not load usage" onRetry={refetch} />
      ) : (
        USAGE_SECTIONS.map(({ key, Component }) => <Component key={key} overview={data} nameOf={nameOf} range={range} />)
      )}
    </div>
  );
}
