import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { kpiScoreService } from "../../../services/kpiScoreService";
import { usePaging } from "../../../hooks/usePaging";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import ReportFigure from "../../ui/ReportFigure";
import { SelectField } from "../../ui/SelectField";
import Spinner from "../../ui/Spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { TablePager } from "../../ui/TablePager";
import { Tooltip } from "../../ui/Tooltip";
import { formatContractDate } from "./commissionView";
import { SHOWN_ONLY, TIMING, cycleOptions, describeMove, formatHalf, gradesNote, leftOutNote, movedNote, noScoreReason, onTimeNote, scoreHelp } from "./kpiView";

/** The Due Date that counts, and what happened to it. */
function Due({ task }) {
  if (!task.due) return "—";
  const note = movedNote(task);
  const text = (
    <span tabIndex={task.moves ? 0 : undefined} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
      <span className="whitespace-nowrap">{formatContractDate(task.due)}</span>
      {task.moves && <span className={note ? "block text-xs text-amber-11" : "block text-xs"}>{note ?? "Moved in time"}</span>}
    </span>
  );
  if (!task.moves) return text;
  return <Tooltip content={<span className="block space-y-1">{task.moves.map((move, i) => <span key={i} className="block">{describeMove(move)}</span>)}</span>}>{text}</Tooltip>;
}

/** The grades and Group Tasks behind a score. A task with neither a grade nor a Due Date has no part in it. */
function Behind({ tasks }) {
  const paging = usePaging(tasks.filter((task) => task.grade != null || task.timing), { initialPageSize: 10 });
  if (paging.total === 0) return <p className="text-sm text-muted-foreground">No grades and no dated Group Tasks in this cycle yet.</p>;
  return (
    <div>
      <Table stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead phone="title">Task</TableHead>
            <TableHead title="What the grade is worth, out of 100, is beside it">Grade</TableHead>
            <TableHead>Due</TableHead>
            <TableHead title="The day this person's own part was marked done">Done</TableHead>
            <TableHead className="text-right" phone="badge">Result</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {paging.rows.map((task) => {
            const timing = TIMING[task.timing];
            return (
              <TableRow key={`${task.kind}-${task.id}`}>
                <TableCell className="max-w-72 md:whitespace-normal">
                  <p className="font-medium text-foreground max-md:truncate">{task.title}</p>
                  <p className="text-xs font-normal text-muted-foreground">{task.kind === "group_task" ? "Group Task" : `Task, ${formatContractDate(task.day)}`}</p>
                </TableCell>
                <TableCell className="tabular-nums text-foreground">
                  {task.grade == null ? <span className="text-muted-foreground">Not graded yet</span> : task.grade}
                  {task.points != null && <span className="text-xs text-muted-foreground"> worth {formatHalf(task.points)}</span>}
                </TableCell>
                <TableCell phone={task.due ? undefined : "hide"} className="tabular-nums text-muted-foreground"><Due task={task} /></TableCell>
                <TableCell phone={task.due ? undefined : "hide"} className="whitespace-nowrap tabular-nums text-muted-foreground">{task.doneOn ? formatContractDate(task.doneOn) : "—"}</TableCell>
                <TableCell className="text-right">{timing ? <StatusBadge label={timing.label} theme={timing.theme} title={timing.title} /> : <span className="text-xs text-muted-foreground">Grade only</span>}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <TablePager {...paging} noun="tasks" className="px-0" />
    </div>
  );
}

/**
 * One person's KPI Score for a Commission Cycle (#1906): the score, its two halves and what is behind them.
 * Their own unless `employeeId` names someone the viewer may open. `initialCycle` is the first day of the cycle
 * to start on (null = the one running); `listLink` shows the way to the Scores list to whoever has one.
 */
export default function KpiScore({ employeeId = null, initialCycle = null, listLink = false }) {
  const [cycle, setCycle] = useState(initialCycle);
  const { data, error } = useQuery({
    queryKey: ["commissionKpi", employeeId, cycle],
    queryFn: () => kpiScoreService.getScore(employeeId, cycle),
    placeholderData: keepPreviousData,
    refetchOnMount: "always",
    retry: false,
  });
  const { data: access } = useQuery({ queryKey: ["commissionKpiAccess"], queryFn: () => kpiScoreService.getAccess(), enabled: listLink });
  const reason = data && noScoreReason(data);
  const leftOut = data && leftOutNote(data);

  return (
    <section aria-label="KPI Score" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Tooltip content={scoreHelp(!employeeId)}>
            <h2 tabIndex={0} className="w-fit rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">KPI Score</h2>
          </Tooltip>
          <p className="text-xs text-muted-foreground">{SHOWN_ONLY}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {listLink && access && (
            <Button asChild variant="outline" size="sm">
              <Link to="/sors/commission?tab=scores">{access === "all" ? "All scores" : "Your people's scores"}</Link>
            </Button>
          )}
          {data && <SelectField aria-label="Cycle" size="sm" value={data.cycleStart} onChange={setCycle} options={cycleOptions(data.cycles)} className="min-w-52" />}
        </div>
      </div>
      {error ? (
        <p className="text-sm text-amber-11">{error.message}</p>
      ) : !data ? (
        <Spinner />
      ) : (
        <>
          <ReportFigure
            stats={[
              { label: reason ? "No score yet" : "Score", value: data.score ?? "—", sub: reason ?? "out of 100" },
              { label: "Grades", value: formatHalf(data.gradesHalf), sub: gradesNote(data) },
              { label: "Group Tasks on time", value: `${data.groupTasks.onTime} of ${data.groupTasks.dated}`, sub: onTimeNote(data) },
            ]}
          />
          {leftOut && <p className="text-xs text-muted-foreground">Group Tasks not counted for on time: {leftOut}.</p>}
          <Behind key={`${data.employee.id}-${data.cycleStart}`} tasks={data.tasks} />
        </>
      )}
    </section>
  );
}
