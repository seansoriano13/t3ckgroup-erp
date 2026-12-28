import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { commissionService } from "../../../services/commissionService";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import ReportFigure from "../../ui/ReportFigure";
import Spinner from "../../ui/Spinner";
import { releaseName } from "./commissionView";

const RULE =
  "For information only: it never changes an amount. A task counts in the period of its due date (the day it was made, if it has none). Cancelled and converted ones are left out. Ungraded ones are counted but not averaged. On time means a Group Task was sent for evaluation on or before its due date; ones with no due date, no record of being sent, or not yet due are not in that count.";

const graded = (n) => `${n} graded`;

/** Tasks and Group Tasks for a period, by default the current release's coverage. Numbers only. */
export default function TaskSummary({ employeeId = null, name = null }) {
  // Null = the period the database picks.
  const [period, setPeriod] = useState(null);
  const { data, error } = useQuery({
    queryKey: ["commissionTasks", employeeId, period?.start, period?.end],
    queryFn: () => commissionService.getTaskSummary(employeeId, period),
    placeholderData: keepPreviousData,
    refetchOnMount: "always",
    retry: false,
  });
  // An end date is always kept: without one the database would go back to its own period.
  const change = (patch) => {
    const next = { start: data.start ?? "", end: data.end, ...period, ...patch };
    if (next.end) setPeriod(next);
  };
  const groups = data?.groupTasks;
  const notCounted = groups && [
    groups.noDueDate > 0 && `${groups.noDueDate} with no due date`,
    groups.noRecord > 0 && `${groups.noRecord} with no record of being sent`,
  ].filter(Boolean).join(" · ");

  return (
    <section aria-label="Task summary" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground" title={RULE}>Task summary</h2>
          <p className="text-xs text-muted-foreground" title={RULE}>
            For information only, by due date
            {data?.isDefault && (data.release ? ` · ${releaseName(data.release)} release coverage` : " · current release period")}
          </p>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2">
            <Input type="date" aria-label="From" containerClassName="w-40" className="h-8" value={period?.start ?? data.start ?? ""} onChange={(e) => change({ start: e.target.value })} />
            <Input type="date" aria-label="To" containerClassName="w-40" className="h-8" value={period?.end ?? data.end ?? ""} onChange={(e) => change({ end: e.target.value })} />
            {period && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setPeriod(null)}>
                Current release
              </Button>
            )}
          </div>
        )}
      </div>
      {error ? (
        <p className="text-sm text-amber-11">{error.message}</p>
      ) : !data ? (
        <Spinner />
      ) : (
        <ReportFigure
          stats={[
            { label: "Tasks", value: data.tasks.count },
            { label: "Average task grade", value: data.tasks.averageGrade ?? "—", sub: graded(data.tasks.graded) },
            { label: "Group Tasks", value: groups.count },
            { label: name ? `${name}'s average member grade` : "Your average member grade", value: groups.averageGrade ?? "—", sub: graded(groups.graded) },
            { label: "Group Tasks sent on time", value: `${groups.onTime} of ${groups.dueCount}`, sub: notCounted || undefined },
          ]}
        />
      )}
    </section>
  );
}
