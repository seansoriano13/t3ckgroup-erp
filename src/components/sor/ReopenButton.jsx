import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import toast from "react-hot-toast";
import { opportunityService } from "../../services/opportunityService";
import { useAuth } from "../../context/AuthContext";
import { employeeService } from "../../services/employeeService";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { SearchSelect } from "../ui/SearchSelect";
import { invalidateOpportunityQueries } from "./invalidateOpportunityQueries";

/** #1985: the last Deal Owner has left, so Reopen asks who takes the SOR. The person reopening is suggested. */
function NewOwnerDialog({ opportunityId, onClose }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [ownerId, setOwnerId] = useState(user?.id ?? "");
  const { data: employees = [] } = useQuery({ queryKey: ["employees"], queryFn: () => employeeService.getAllEmployees() });
  const options = employees
    .map((e) => ({ value: e.id, label: e.name, detail: e.id === user?.id ? "You" : undefined }))
    .sort((a, b) => (a.label || "").localeCompare(b.label || ""));

  const reopen = useMutation({
    mutationFn: () => opportunityService.reopenWithOwner(opportunityId, ownerId),
    onSuccess: () => {
      toast.success("Deal reopened.");
      invalidateOpportunityQueries(queryClient);
      onClose();
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Who is the new Deal Owner?</DialogTitle>
          <DialogDescription>The last Deal Owner no longer works here, or there is none.</DialogDescription>
        </DialogHeader>
        <SearchSelect
          aria-label="New Deal Owner"
          options={options}
          value={ownerId}
          onChange={setOwnerId}
          placeholder="Pick a person"
          searchPlaceholder="Search by name"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!options.some((o) => o.value === ownerId) || reopen.isPending} onClick={() => reopen.mutate()}>
            Reopen
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Issue #813 — "Reopen" on a Lost deal, in the header spot "Mark as Lost" holds
 * on an open deal. `reopen_opportunity` is the real gate (Lost only, permission,
 * where the deal goes back to); this only calls it and reports what it says.
 */
export default function ReopenButton({ opportunity }) {
  const queryClient = useQueryClient();
  const [askOwner, setAskOwner] = useState(false);

  const reopen = useMutation({
    mutationFn: () => opportunityService.reopen(opportunity.id),
    onSuccess: () => {
      toast.success("Deal reopened.");
      invalidateOpportunityQueries(queryClient);
    },
    onError: (err) => (err.needsDealOwner ? setAskOwner(true) : toast.error(err.message)),
  });

  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="gap-1"
        disabled={reopen.isPending}
        onClick={() => reopen.mutate()}
      >
        <RotateCcw size={12} />
        Reopen
      </Button>
      {askOwner && <NewOwnerDialog opportunityId={opportunity.id} onClose={() => setAskOwner(false)} />}
    </>
  );
}
