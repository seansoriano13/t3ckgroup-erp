import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Link2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import TabGroup from "@/components/ui/TabGroup";
import Spinner from "@/components/ui/Spinner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { openRecordWindow } from "@/utils/recordLink";
import {
  groupTaskReferenceService,
  referenceHiddenText,
  referenceKindLabel,
  referenceTarget,
  isStageCreatedGroupTask,
  groupTaskReferencesKey,
  REFERENCE_KINDS,
  REFERENCE_KIND,
  REFERENCE_STATE,
} from "@/services/groupTaskReferenceService";


/** A record's number (in monospace, as every record number is) and its title, with a dot between. */
function RecordLine({ number, title, fallback }) {
  if (!number && !title) return <>{fallback}</>;
  return (
    <>
      {number && <span className="font-mono">{number}</span>}
      {number && title ? " · " : ""}
      {title}
    </>
  );
}

/** One pinned link. A record the viewer cannot read, or that is gone, is plain words and does not open. */
function ReferenceLink({ reference }) {
  const target = referenceTarget(reference);
  if (reference.state !== REFERENCE_STATE.OPEN || !target) {
    return <span className="text-muted-foreground">{referenceHiddenText(reference.state, reference.kind)}</span>;
  }
  if (target.window) {
    return (
      <Button variant="link" size="xs" className="h-auto min-w-0 justify-start p-0 text-left" onClick={() => openRecordWindow(target.window)}>
        <span className="truncate"><RecordLine number={reference.number} title={reference.title} fallback={referenceKindLabel(reference.kind)} /></span>
      </Button>
    );
  }
  return (
    <Link
      to={target.to}
      className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <RecordLine number={reference.number} title={reference.title} fallback={referenceKindLabel(reference.kind)} />
    </Link>
  );
}

function ReferencePicker({ open, onOpenChange, taskId, taken, onAdded }) {
  const [kind, setKind] = useState(REFERENCE_KIND.PURCHASE_REQUEST);
  const [term, setTerm] = useState("");
  const search = useQuery({
    queryKey: ["group-task-reference-search", kind, term.trim()],
    queryFn: () => groupTaskReferenceService.search(kind, term),
    enabled: open && term.trim().length >= 2,
  });
  const add = useMutation({
    mutationFn: (recordId) => groupTaskReferenceService.add(taskId, kind, recordId),
    onSuccess: () => {
      toast.success("Reference added");
      onAdded();
      onOpenChange(false);
    },
    onError: (err) => toast.error(err?.message || "Could not add the Reference."),
  });
  const results = (search.data ?? []).filter((r) => !taken.has(`${kind}:${r.recordId}`));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent layer="dialog-over" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a Reference</DialogTitle>
          <DialogDescription>Pick the record this task is about.</DialogDescription>
        </DialogHeader>
        <TabGroup
          label="Kind of record"
          tabs={REFERENCE_KINDS.map((k) => ({ value: k.value, label: k.label }))}
          activeTab={kind}
          onChange={setKind}
        />
        <Input
          autoFocus
          label="Number or title"
          placeholder="Type at least 2 letters or digits"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
          {term.trim().length < 2 ? (
            <p className="p-3 text-sm text-muted-foreground">Search by number or title.</p>
          ) : search.isLoading ? (
            <div className="flex justify-center p-4">
              <Spinner />
            </div>
          ) : search.isError ? (
            <p className="p-3 text-sm text-destructive">Search failed. Try again.</p>
          ) : results.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">Nothing found.</p>
          ) : (
            <ul className="divide-y divide-border">
              {results.map((r) => (
                <li key={r.recordId}>
                  <Button
                    variant="ghost"
                    className="h-auto w-full justify-start rounded-none px-3 py-2 text-left"
                    disabled={add.isPending}
                    onClick={() => add.mutate(r.recordId)}
                  >
                    <span className="truncate"><RecordLine number={r.number} title={r.title} fallback="Untitled" /></span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * References pinned at the top of a Group Task made by hand. The creator and Group Task managers add and
 * remove; everyone else only reads. Shows nothing on a stage-created task.
 */
export default function GroupTaskReferences({ task, canEdit = false }) {
  const queryClient = useQueryClient();
  const [picking, setPicking] = useState(false);
  const taskId = task?.id;
  const hidden = !taskId || isStageCreatedGroupTask(task);

  const { data: references = [] } = useQuery({
    queryKey: groupTaskReferencesKey(taskId),
    queryFn: () => groupTaskReferenceService.list(taskId),
    enabled: !hidden,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: groupTaskReferencesKey(taskId) });
    queryClient.invalidateQueries({ queryKey: ["groupHistory", taskId] });
  };
  const remove = useMutation({
    mutationFn: (id) => groupTaskReferenceService.remove(id),
    onSuccess: refresh,
    onError: (err) => toast.error(err?.message || "Could not remove the Reference."),
  });

  if (hidden || (references.length === 0 && !canEdit)) return null;
  const taken = new Set(references.map((r) => `${r.kind}:${r.recordId}`));

  return (
    <section aria-label="References" className="animate-content-in stagger-1 rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Link2 className="size-3.5" aria-hidden="true" />
          References
        </h4>
        {canEdit && (
          <Button variant="outline" size="xs" onClick={() => setPicking(true)}>
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        )}
      </div>
      {references.length === 0 ? (
        <p className="border-t border-border px-4 py-2 text-sm text-muted-foreground">
          No References yet. Add the Purchase Request, SOR, IPAS or Canvass this task is about.
        </p>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {references.map((reference) => (
            <li key={reference.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="w-28 shrink-0 text-label font-semibold uppercase tracking-wider text-muted-foreground">
                {referenceKindLabel(reference.kind)}
              </span>
              <span className="flex min-w-0 flex-1">
                <ReferenceLink reference={reference} />
              </span>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${referenceKindLabel(reference.kind)} Reference`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(reference.id)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && <ReferencePicker open={picking} onOpenChange={setPicking} taskId={taskId} taken={taken} onAdded={refresh} />}
    </section>
  );
}
