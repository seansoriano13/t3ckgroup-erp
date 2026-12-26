import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { addDays } from "date-fns";
import { Clapperboard } from "lucide-react";
import Avatar from "@/components/Avatar";
import EmptyState from "@/components/ui/EmptyState";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import { NoteText } from "@/components/ui/MentionTextarea";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import ReportFigure from "@/components/ui/ReportFigure";
import SectionHeader from "@/components/ui/SectionHeader";
import { SortHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useTableSort } from "@/hooks/useTableSort";
import { REELS } from "@/components/release-notes/reels";
import { releaseReelService } from "@/services/releaseReelService";
import { formatWhen, formatWhenShort } from "@/lib/activityLog";
import { manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate";
import { summarizeReels } from "@/lib/reelStats";
import { formatPercent } from "@/lib/usageStats";
import { DailyActiveChart, Meters, RankedBars, RetentionChart } from "./UsageCharts";

const NUM = "text-right tabular-nums";
const RANGES = [
  { value: "all", label: "Since the first reel" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];
const people = (n) => `${n} ${n === 1 ? "person" : "people"}`;

function Headline({ summary: s, nameOf }) {
  return (
    <ReportFigure
      label="People who watched a reel"
      figure={s.watchers}
      note={`${formatPercent(s.adoption)} of ${people(s.staff)}`}
      stats={[
        { label: "Watched to the end", value: formatPercent(s.finishedShare), sub: "of the reels people opened" },
        { label: "Average watched", value: formatPercent(s.watchedShare), sub: "of a reel's length" },
        { label: "Comments", value: s.comments },
        { label: "Saves", value: s.saves },
        { label: "Shares", value: s.shares },
      ]}
      chart={
        s.daily.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-foreground">People watching per day</h3>
            <p className="mt-0.5 mb-3 text-sm text-muted-foreground">Hover a day to see who watched.</p>
            <DailyActiveChart daily={s.daily} average={0} nameOf={nameOf} what="watched" height={240} />
          </div>
        )
      }
    />
  );
}

const OFFER_LABELS = { whats_new: "What's New, when they open the ERP", dashboard: "The card on the Dashboard" };

function GettingThere({ summary }) {
  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <section className="space-y-4">
        <SectionHeader title="When the ERP offers a reel" description="Of the people who saw the offer, how many pressed Watch." />
        <Meters
          rows={summary.offers.map((o) => ({
            key: o.place,
            label: OFFER_LABELS[o.place],
            share: o.share,
            note: o.shown ? `${o.watched} of ${o.shown}` : "Not shown yet",
            tip: `${o.watched} of ${people(o.shown)} who saw it pressed Watch`,
          }))}
        />
      </section>
      <section className="space-y-4">
        <SectionHeader title="How people get to a reel" description="Every time a reel was opened, by where from." />
        <RankedBars
          rows={summary.sources}
          label={(s) => s.label}
          value={(s) => s.views}
          tip={(s) => `${s.label}: opened ${s.views} ${s.views === 1 ? "time" : "times"}`}
        />
      </section>
    </div>
  );
}

const REEL_SORT = {
  title: (r) => r.title,
  people: (r) => r.people,
  finished: (r) => r.finished,
  watched: (r) => r.watched,
  sound: (r) => r.sound,
  page: (r) => r.openedPage,
  comments: (r) => r.comments,
  saves: (r) => r.saves,
  shares: (r) => r.shares,
};
const REEL_COLUMNS = [
  ["people", "People", (r, staff) => `${r.people} of ${staff}`],
  ["finished", "To the end", (r) => r.finished],
  ["watched", "Average watched", (r) => (r.people ? formatPercent(r.watched) : "0%")],
  ["sound", "With sound", (r) => r.sound],
  ["page", "Opened the page", (r) => r.openedPage],
  ["comments", "Comments", (r) => r.comments],
  ["saves", "Saves", (r) => r.saves],
  ["shares", "Shares", (r) => r.shares],
];

function EachReel({ summary }) {
  const { sorted, sort, toggle } = useTableSort(summary.reels, REEL_SORT);
  return (
    <section className="space-y-3">
      <SectionHeader title="Each reel" description="Every count is people, not presses, except comments and shares. Click a heading to sort." />
      <Table tableId="reel-usage" scrollCue stackOnPhone>
        <TableHeader>
          <TableRow>
            <SortHead id="title" phone="title" sortKey="title" sort={sort} onSort={toggle}>Reel</SortHead>
            {REEL_COLUMNS.map(([key, label]) => (
              <SortHead key={key} id={key} phone="meta" sortKey={key} sort={sort} onSort={toggle} className={NUM}>{label}</SortHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="text-sm font-semibold">
                {r.retired ? (
                  <>
                    {r.title} <span className="font-normal text-muted-foreground">(taken down)</span>
                  </>
                ) : (
                  <Link to={`/release-notes?reel=${r.id}`} className="hover:underline">{r.title}</Link>
                )}
              </TableCell>
              {REEL_COLUMNS.map(([key, , show]) => (
                <TableCell key={key} className={`${NUM} text-sm`}>{show(r, summary.staff)}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function WherePeopleStop({ summary }) {
  const seen = summary.reels.filter((r) => r.people > 0 && !r.retired);
  const [picked, setPicked] = useState(null);
  const reel = seen.find((r) => r.id === picked) ?? seen[0];
  if (!reel) return null;
  return (
    <section className="space-y-4">
      <SectionHeader title="Where people stop" description="How many of the people who opened the reel were still watching at each moment. A sharp drop is where it loses them.">
        <FilterSelect
          options={seen.map((r) => ({ value: r.id, label: r.title }))}
          value={reel.id}
          onChange={setPicked}
          label="Reel"
          allValue={seen[0].id}
          wrapperClassName="w-72 max-w-full"
        />
      </SectionHeader>
      <RetentionChart tenths={reel.tenths} seconds={reel.seconds} />
    </section>
  );
}

const ROSTER_FILTERS = {
  all: { label: "Everyone", keep: () => true },
  none: { label: "Has not watched any", keep: (p) => p.watched === 0 },
  some: { label: "Watched at least one", keep: (p) => p.watched > 0 },
};
const ROSTER_SORT = {
  name: (p) => p.name || "",
  department: (p) => p.department || "",
  watched: (p) => p.watched,
  finished: (p) => p.finished,
  last: (p) => (p.last ? new Date(p.last) : null),
};

function WhoWatched({ summary }) {
  const [filter, setFilter] = useState("all");
  const rows = useMemo(() => summary.roster.filter(ROSTER_FILTERS[filter].keep), [summary.roster, filter]);
  const { sorted, sort, toggle } = useTableSort(rows, ROSTER_SORT);
  return (
    <section className="space-y-3">
      <SectionHeader title="Who watched" description="For the reels in the ERP now.">
        <FilterSelect
          options={Object.entries(ROSTER_FILTERS).map(([value, { label, keep }]) => ({ value, label: `${label} (${summary.roster.filter(keep).length})` }))}
          value={filter}
          onChange={setFilter}
          label="Show"
          wrapperClassName="w-60"
        />
      </SectionHeader>
      <Table tableId="reel-people" scrollCue stackOnPhone>
        <TableHeader>
          <TableRow>
            <SortHead id="name" phone="title" sortKey="name" sort={sort} onSort={toggle}>Person</SortHead>
            <SortHead id="department" phone="meta" sortKey="department" sort={sort} onSort={toggle}>Department</SortHead>
            <SortHead id="watched" phone="meta" sortKey="watched" sort={sort} onSort={toggle} className={NUM}>Opened</SortHead>
            <SortHead id="finished" phone="meta" sortKey="finished" sort={sort} onSort={toggle} className={NUM}>To the end</SortHead>
            <SortHead id="last" phone="meta" sortKey="last" sort={sort} onSort={toggle}>Last watched</SortHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="text-sm font-semibold">{p.name || "Unnamed"}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{p.department || "None"}</TableCell>
              <TableCell className={`${NUM} text-sm`}>{p.watched} of {REELS.length}</TableCell>
              <TableCell className={`${NUM} text-sm`}>{p.finished}</TableCell>
              <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{p.last ? formatWhen(p.last) : "Not yet"}</TableCell>
            </TableRow>
          ))}
          {sorted.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">No one here.</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </section>
  );
}

function LatestComments() {
  const { data = [], isError } = useQuery({ queryKey: ["releaseReelComments", "latest"], queryFn: () => releaseReelService.latestComments() });
  if (isError || data.length === 0) return null;
  const titleOf = (id) => REELS.find((r) => r.id === id)?.title;
  return (
    <section className="space-y-3">
      <SectionHeader title="Latest comments" />
      <ul className="divide-y divide-border">
        {data.map((c) => (
          <li key={c.id}>
            <Link to={`/release-notes?reel=${c.reel_id}&comment=${c.id}`} className="flex gap-3 rounded-lg px-2 py-3 hover:bg-muted/60">
              <Avatar name={c.author?.name || "?"} src={c.author?.avatar_path} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">{c.author?.name || "Someone"}</span> on {titleOf(c.reel_id) ?? "an older reel"}, {formatWhenShort(c.created_at)}
                </span>
                <NoteText content={c.content} mentions={c.mentions} className="mt-0.5 line-clamp-2 text-sm text-foreground" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Reels tab of the Activity Log (Super Admin only): who watches the release reels, how far, and how they got there. */
export default function ReelsTab() {
  const [days, setDays] = useState("all");
  const range = useMemo(() => {
    const to = manilaToday();
    return { from: days === "all" ? null : manilaDate(addDays(parseManilaDate(to), 1 - Number(days))), to };
  }, [days]);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["releaseReelReport", range.from, range.to],
    queryFn: () => releaseReelService.report(range),
    staleTime: 30_000,
    retry: false,
  });
  const summary = useMemo(() => (data ? summarizeReels(data, REELS, range) : null), [data, range]);
  const nameOf = useMemo(() => {
    const names = new Map((data?.people ?? []).map((p) => [p.id, p.name || "Unnamed"]));
    return (id) => names.get(id) ?? "Former employee";
  }, [data]);

  return (
    <div className="space-y-10">
      <FilterSelect options={RANGES} value={days} onChange={setDays} label="Date range" wrapperClassName="w-56" />
      {isLoading ? (
        <PageLoading label="reels" />
      ) : isError || !summary ? (
        <QueryError title="Could not load how reels are used" onRetry={refetch} />
      ) : (
        <>
          <Headline summary={summary} nameOf={nameOf} />
          {summary.watchers === 0 && (
            <EmptyState icon={Clapperboard} title="Nobody has watched a reel in this range" description="It shows here as soon as someone does." className="py-6" />
          )}
          <GettingThere summary={summary} />
          <EachReel summary={summary} />
          <WherePeopleStop summary={summary} />
          <WhoWatched summary={summary} />
          <LatestComments />
        </>
      )}
    </div>
  );
}
