import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import QueryError from "@/components/ui/QueryError";
import { useAuth } from "@/context/AuthContext";
import { formatManilaTime } from "@/lib/manilaDate";
import { facilityJobsService } from "@/services/facilityJobsService";
import { useDayIsOpen, useExtraJobs, useJobChange } from "./useExtraJobs";

const MAX = 120;

function JobRow({ job, canChange, change }) {
  const [name, setName] = useState(null);
  const editing = name !== null;

  if (editing) {
    const save = (e) => {
      e.preventDefault();
      if (!name.trim()) return;
      change.mutate(() => facilityJobsService.rename(job.id, name.trim()), { onSuccess: () => setName(null) });
    };
    return (
      <li className="p-2">
        <form onSubmit={save} className="flex flex-wrap items-center gap-2">
          <Input
            value={name}
            maxLength={MAX}
            aria-label={`Name of ${job.name}`}
            onChange={(e) => setName(e.target.value)}
            containerClassName="min-w-40 flex-1"
            className="h-12"
            autoFocus
          />
          <Button type="button" variant="ghost" className="h-12" onClick={() => setName(null)}>
            Cancel
          </Button>
          <Button type="submit" className="h-12" disabled={!name.trim() || change.isPending}>
            Save
          </Button>
        </form>
      </li>
    );
  }
  return (
    <li className="flex min-h-14 items-center gap-1 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{job.name}</p>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {job.person?.name ?? "Someone"} · {formatManilaTime(job.created_at)}
        </p>
      </div>
      {canChange && (
        <>
          <Button variant="ghost" size="icon" className="size-12" aria-label={`Rename ${job.name}`} disabled={change.isPending} onClick={() => setName(job.name)}>
            <Pencil />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-12"
            aria-label={`Remove ${job.name}`}
            disabled={change.isPending}
            onClick={() => change.mutate(() => facilityJobsService.remove(job.id))}
          >
            <Trash2 />
          </Button>
        </>
      )}
    </li>
  );
}

/**
 * Work of the day that is not an area, such as an errand (#1857). Everyone reads it. `staff` log their
 * own today, and change their own until that day's task is graded.
 */
export default function ExtraJobs({ date, past, staff }) {
  const { user } = useAuth();
  const [name, setName] = useState("");
  const { data: jobs = [], isLoading, isError, refetch } = useExtraJobs(date);
  const open = useDayIsOpen(date, user?.id, staff);
  const change = useJobChange();
  const canAdd = open && !past;

  if (isError) return <QueryError title="The extra jobs could not be loaded." onRetry={refetch} />;
  if (isLoading || (!jobs.length && !canAdd)) return null;

  const add = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    change.mutate(() => facilityJobsService.add(date, name.trim()), { onSuccess: () => setName("") });
  };

  return (
    <section aria-label="Extra jobs" className="space-y-1.5">
      <h2 className="text-sm font-semibold text-foreground">Extra jobs</h2>
      {jobs.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {jobs.map((job) => (
            <JobRow key={job.id} job={job} canChange={open && job.employee_id === user?.id} change={change} />
          ))}
        </ul>
      )}
      {canAdd && (
        <form onSubmit={add} className="flex items-center gap-2">
          <Input
            value={name}
            maxLength={MAX}
            placeholder="Such as an errand"
            aria-label="New extra job"
            onChange={(e) => setName(e.target.value)}
            containerClassName="min-w-0 flex-1"
            className="h-12"
          />
          <Button type="submit" className="h-12" disabled={!name.trim() || change.isPending}>
            <Plus /> Add
          </Button>
        </form>
      )}
    </section>
  );
}
