import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { commissionService } from "../../../services/commissionService";
import { usePaging } from "../../../hooks/usePaging";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import PageLoading from "../../ui/PageLoading";
import { TablePager } from "../../ui/TablePager";
import StatusBadge from "../../StatusBadge";
import { CONFIRMATION_STATE } from "./commissionView";
import ConfirmationHistory from "./ConfirmationHistory";

function Answer({ releaseId, person, onClose }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const send = useMutation({
    mutationFn: () => commissionService.answerDispute(releaseId, person.employee.id, note.trim()),
    onSuccess: () => toast.success("Answer sent."),
    onError: (err) => toast.error(err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["commissionConfirmations", releaseId] }),
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Answer ${person.employee.name}`}
      description="They are told, and asked to confirm again."
      confirmLabel="Send answer"
      confirmDisabled={!note.trim()}
      onConfirm={() => send.mutate()}
    >
      <Input aria-label="Your answer" placeholder="Your answer" value={note} onChange={(e) => setNote(e.target.value)} />
    </ConfirmDialog>
  );
}

/** Who has confirmed on a Released release, who has not, and who is in dispute. No amounts. */
export default function ReleaseConfirmations({ releaseId }) {
  const [answering, setAnswering] = useState(null);
  const { data, error, isLoading } = useQuery({
    queryKey: ["commissionConfirmations", releaseId],
    queryFn: () => commissionService.getReleaseConfirmations(releaseId),
    retry: false,
  });
  const people = data?.people ?? [];
  const paging = usePaging(people);

  if (isLoading) return <PageLoading />;
  if (error) return <p className="text-sm text-muted-foreground">Couldn&apos;t load who has confirmed.</p>;

  return (
    <section aria-label="Received Confirmations" className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">Received Confirmations</h3>
      <ul className="divide-y divide-border/60">
        {paging.rows.map((person) => (
          <li key={person.employee.id} aria-label={person.employee.name} className="space-y-1 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">{person.employee.name}</p>
              <div className="flex flex-wrap items-center gap-2">
                {person.overdue && <StatusBadge label="Over 7 days" theme="red" title="Not confirmed Received 7 days after it was marked Released" />}
                <StatusBadge {...CONFIRMATION_STATE[person.state]} />
                {data.canAnswer && person.state === "disputed" && (
                  <Button type="button" variant="outline" size="sm" aria-label={`Answer ${person.employee.name}`} onClick={() => setAnswering(person)}>
                    Answer
                  </Button>
                )}
              </div>
            </div>
            <ConfirmationHistory history={person.history} />
          </li>
        ))}
      </ul>
      {people.length > 0 && <TablePager {...paging} noun="people" />}
      {answering && <Answer releaseId={releaseId} person={answering} onClose={() => setAnswering(null)} />}
    </section>
  );
}
