import { useState } from "react";
import { useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { usePaging } from "../../../hooks/usePaging";
import { useRecordParam } from "../../../hooks/useRecordParam";
import Avatar from "../../Avatar";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import ModalShell from "../../ui/ModalShell";
import PageLoading from "../../ui/PageLoading";
import QueryError from "../../ui/QueryError";
import { SelectField } from "../../ui/SelectField";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { TablePager } from "../../ui/TablePager";
import WarningLine from "../../ui/WarningLine";
import KpiScore from "./KpiScore";
import { countOpen, countsNote, cycleName, cycleOptions, formatHalf, noScoreReason, openFirst, openNote, standingBadge } from "./kpiView";

/**
 * The KPI Scores of one cycle (#1906), no amounts: everyone for the full view and HR, a head's own people for a
 * head. The database refuses anyone else. A name opens that person's score (`?person=<id>`), `?cycle=<first day>`
 * names the cycle. Once a cycle is over, what is still open comes first (#1907).
 */
export default function ScoresTab() {
  const [params, setParams] = useSearchParams();
  const cycle = params.get("cycle");
  const setCycle = (next) =>
    setParams((prev) => {
      const now = new URLSearchParams(prev);
      now.set("cycle", next);
      return now;
    }, { replace: true });
  const [search, setSearch] = useState("");
  const { recordId, open, close } = useRecordParam("person");
  const { data, error, refetch } = useQuery({
    queryKey: ["commissionKpiScores", cycle],
    queryFn: () => kpiScoreService.getScores(cycle),
    placeholderData: keepPreviousData,
    refetchOnMount: "always",
    retry: false,
  });
  const words = search.trim().toLowerCase();
  const people = openFirst(data?.people ?? []).filter((p) => `${p.employee.name} ${p.department ?? ""}`.toLowerCase().includes(words));
  const paging = usePaging(people);

  if (error) return <QueryError title="Couldn't load the scores" onRetry={refetch} />;
  if (!data) return <PageLoading />;
  const opened = recordId && data.people.find((p) => p.employee.id === recordId);
  const name = opened ? opened.employee.name : "KPI Score";
  const isOver = !!data.standing?.isOver;
  const nobodyDecides = data.level === "all" && data.standing && !data.standing.decider;

  return (
    <section aria-label="KPI Scores" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">KPI Scores</h2>
          <p className="text-xs text-muted-foreground">
            {data.level === "people" ? "Your people. " : ""}{countsNote(data)}
          </p>
          {data.people.some((p) => p.reason === "no_grade_points") && (
            <WarningLine>No scores yet: a Super Admin has to set what each grade is worth, on the Formula tab.</WarningLine>
          )}
          {nobodyDecides && (
            <WarningLine>Nobody can type or answer scores yet: a Super Admin has to set the Commission Final Approvers in Settings &gt; Approvers.</WarningLine>
          )}
          {isOver && <p className="text-xs text-foreground">{openNote(countOpen(data.people)) ? `Still open: ${openNote(countOpen(data.people))}.` : "Nothing is open."}</p>}
          {data.before && (
            <p className="text-xs text-foreground">
              {cycleName(data.before)} still has {openNote(data.before)}.{" "}
              <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setCycle(data.before.start)}>Open it</Button>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Find a person" placeholder="Find a person" icon={Search} value={search} onChange={(e) => setSearch(e.target.value)} containerClassName="w-52" className="h-9" />
          <SelectField aria-label="Cycle" size="sm" value={data.cycleStart} onChange={setCycle} options={cycleOptions(data.cycles)} className="min-w-52" />
        </div>
      </div>
      {people.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">
          {words ? "No one by that name." : "You have no people in this cycle. In Sales, they are the people on an SOR won in it that names you as Sales Director."}
        </p>
      ) : (
        <div>
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">Person</TableHead>
                <TableHead phone="hide">Department</TableHead>
                <TableHead title="The average of what their grades are worth, out of 100">Grades</TableHead>
                <TableHead title="Group Tasks with their own part marked done by the Due Date">On time</TableHead>
                {isOver && <TableHead>Status</TableHead>}
                <TableHead className="text-right" phone="badge">Score</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((p) => {
                const reason = noScoreReason({ ...p, standing: data.standing && (p.employee.id === data.standing.decider?.id ? {} : data.standing) });
                const badge = standingBadge(p);
                return (
                  <TableRow key={p.employee.id} onClick={() => open(p.employee.id)} className="cursor-pointer">
                    <TableCell>
                      <span className="flex items-center gap-2.5">
                        <Avatar employeeId={p.employee.id} name={p.employee.name} src={p.employee.avatarPath} size="sm" />
                        <Button type="button" variant="link" className="h-auto min-w-0 justify-start p-0 font-medium text-foreground" onClick={(e) => { e.stopPropagation(); open(p.employee.id); }}>
                          <span className="truncate">{p.employee.name}</span>
                        </Button>
                      </span>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{p.department || "—"}</TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">
                      {p.grades.count === 0 ? "None" : <>{p.gradesHalf != null && `${formatHalf(p.gradesHalf)} `}<span className="text-xs">from {p.grades.count}</span></>}
                    </TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">
                      {p.groupTasks.dated === 0 ? "None" : `${p.groupTasks.onTime} of ${p.groupTasks.dated}`}
                      {!p.groupTasks.used && p.groupTasks.dated > 0 && <span className="text-xs"> (not counted)</span>}
                    </TableCell>
                    {isOver && <TableCell phone={badge ? undefined : "hide"}>{badge ? <StatusBadge {...badge} /> : null}</TableCell>}
                    <TableCell className="text-right">
                      {reason ? <span className="text-xs text-muted-foreground" title={reason}>No score yet</span> : <span className="font-semibold tabular-nums text-foreground">{p.score}</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="people" className="px-0" />
        </div>
      )}
      <ModalShell open={!!recordId} onOpenChange={(next) => !next && close()} size="wide" badge="C" title={name} crumbs={["Scores", name]} cancelLabel="Close" escLabel="to close" bodyClassName="overflow-y-auto p-6">
        {recordId && <KpiScore key={`${recordId}-${data.cycleStart}`} employeeId={recordId} initialCycle={data.cycleStart} />}
      </ModalShell>
    </section>
  );
}
