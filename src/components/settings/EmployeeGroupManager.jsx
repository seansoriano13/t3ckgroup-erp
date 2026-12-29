import { Input } from "@/components/ui/input";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Archive, ArchiveRestore, Trash2, Users, ChevronDown, ChevronUp } from "lucide-react";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import PageLoading from "@/components/ui/PageLoading";
import { RequiredMark } from "@/components/ui/RequiredMark";
import { Switch } from "@/components/ui/switch";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import PeoplePicker from "@/components/ui/PeoplePicker";
import { useAuth } from "@/context/AuthContext";
import { employeeGroupService } from "@/services/employeeGroupService";
import { teamChatService } from "@/services/teamChatService";
import { refusal } from "@/utils/refusal";
import { SELECTOR_TYPES } from "@/utils/resolvePeople";
import { FieldBox } from "@/components/ui/FieldBox";
import SettingsCard from "./SettingsCard";


/**
 * Issue #201 — Employee Groups in Settings, Super Admin only (the page gates
 * the section; the service and RLS refuse anyone else regardless).
 *
 * The same card pattern as LeadSourceManager. Each group opens in place with
 * a member picker, a Team picker and the live list of who it resolves to.
 */
export default function EmployeeGroupManager() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [openId, setOpenId] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);

  const { data: groups = [], isLoading } = useQuery({
    queryKey: ["employeeGroups", "all"],
    queryFn: () => employeeGroupService.list({ includeArchived: true }),
  });

  const { data: chatOnIds = [] } = useQuery({
    queryKey: ["employeeGroups", "teamChats"],
    queryFn: () => teamChatService.listOnGroupIds(),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["employeeGroups"] });
  const onError = (err) => toast.error(refusal(err));

  const createMutation = useMutation({
    mutationFn: () => employeeGroupService.create({ name: newName, description: newDescription }, user?.id),
    onSuccess: (group) => {
      refresh();
      toast.success("Employee Group created.");
      setNewName("");
      setNewDescription("");
      setIsAdding(false);
      setOpenId(group.id);
    },
    onError,
  });

  const changeMutation = useMutation({
    mutationFn: ({ run }) => run(),
    onSuccess: refresh,
    onError,
  });
  const change = (run) => changeMutation.mutate({ run });

  const deleteMutation = useMutation({
    mutationFn: (group) => employeeGroupService.remove(group.id, user?.id),
    onSuccess: () => {
      refresh();
      toast.success("Employee Group deleted.");
      setPendingDelete(null);
    },
    onError: (err) => {
      setPendingDelete(null);
      onError(err);
    },
  });

  const active = groups.filter((g) => !g.archived_at);
  const archived = groups.filter((g) => g.archived_at);

  return (
    <SettingsCard
      title="Employee groups"
      description="Named sets of people any Sales Flow setting can point at. A group always means its current members — hand-picked people plus everyone on its Teams."
      action={
        !isAdding && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => setIsAdding(true)}
          >
            <Plus size={14} /> New Group
          </Button>
        )
      }
    >
      <div className="p-5">
        {isAdding && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createMutation.mutate();
            }}
            className="mb-5 grid gap-3 rounded-xl border border-border bg-muted/20 p-4 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end"
          >
            {/* Labels sit above their inputs, so both fields line up and keep their full width. */}
            <FieldBox label="Name" required bare>
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Purchasing" required />
            </FieldBox>
            <FieldBox label="Description (optional)" bare>
              <Input value={newDescription} onChange={(e) => setNewDescription(e.target.value)} />
            </FieldBox>
            {/* sm:mb-1 centres the buttons on the 40px boxes beside them. */}
            <div className="flex items-center gap-2 sm:mb-1">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAdding(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createMutation.isPending}
              >
                Create
              </Button>
            </div>
          </form>
        )}

        {isLoading ? (
          <PageLoading label="employee groups" className="py-6" />
        ) : groups.length === 0 ? (
          <EmptyState icon={Users} title="No Employee Groups yet" description="Add the first one with New Group." className="py-8" />
        ) : (
          <div className="space-y-2.5">
            {[...active, ...archived].map((group) => (
              <GroupCard
                // Re-keyed on the saved details so the inputs start from them again after a save.
                key={`${group.id}:${group.name}:${group.description ?? ""}`}
                group={group}
                isOpen={openId === group.id}
                onToggle={() => setOpenId(openId === group.id ? null : group.id)}
                busy={changeMutation.isPending}
                onRename={(patch) => change(() => employeeGroupService.rename(group.id, patch, user?.id))}
                onSetMembers={(ids) => change(() => employeeGroupService.setMembers(group.id, ids, user?.id))}
                onSetTeams={(teams) => change(() => employeeGroupService.setTeams(group.id, teams, user?.id))}
                onArchive={() => change(() => employeeGroupService.archive(group.id, user?.id))}
                onRestore={() => change(() => employeeGroupService.restore(group.id, user?.id))}
                onDelete={() => setPendingDelete(group)}
                chatOn={chatOnIds.includes(group.id)}
                onSetChat={(on) => change(() => teamChatService.setOn(group.id, on))}
              />
            ))}
          </div>
        )}

        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title={`Delete "${pendingDelete?.name}"?`}
          description="Deleting is refused while any Sales Flow or published version still uses this group. Archive it instead to hide it from pickers. Its team chat and the messages in it are deleted too."
          confirmLabel="Delete"
          tone="destructive"
          confirmDisabled={deleteMutation.isPending}
          onConfirm={() => pendingDelete && deleteMutation.mutate(pendingDelete)}
        />
      </div>
    </SettingsCard>
  );
}

function GroupCard({ group, isOpen, onToggle, busy, onRename, onSetMembers, onSetTeams, onArchive, onRestore, onDelete, chatOn, onSetChat }) {
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description || "");
  const isArchived = Boolean(group.archived_at);
  const detailsChanged = name.trim() !== group.name || (description.trim() || null) !== (group.description || null);

  return (
    <div className={`rounded-xl border border-border ${isArchived ? "bg-muted/20 opacity-70" : "bg-card"}`}>
      <Button
        type="button"
        variant="ghost"
        onClick={onToggle}
        className="h-auto w-full justify-between gap-3 p-3 text-left rounded-xl"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Users size={15} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-foreground">
              {group.name}
              {isArchived && <span className="ml-2 text-label font-semibold uppercase text-muted-foreground">Archived</span>}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {group.memberIds.length} {group.memberIds.length === 1 ? "person" : "people"}
              {group.description ? ` · ${group.description}` : ""}
            </p>
          </div>
        </div>
        {isOpen ? <ChevronUp size={16} className="text-muted-foreground" /> : <ChevronDown size={16} className="text-muted-foreground" />}
      </Button>

      {isOpen && (
        <div className="space-y-4 border-t border-border p-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end">
            <FieldBox label="Name" bare>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </FieldBox>
            <FieldBox label="Description" bare>
              <Input value={description} onChange={(e) => setDescription(e.target.value)} />
            </FieldBox>
            <Button
              type="button"
              disabled={!detailsChanged || busy}
              onClick={() => onRename({ name, description })}
            >
              Save
            </Button>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-bold text-muted-foreground">Hand-picked people</p>
            <PeoplePicker
              types={[SELECTOR_TYPES.EMPLOYEE]}
              placeholder="Add person"
              disabled={busy}
              value={group.employeeIds.map((id) => ({ type: SELECTOR_TYPES.EMPLOYEE, id }))}
              onChange={(selectors) => onSetMembers(selectors.map((s) => s.id))}
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-bold text-muted-foreground">Whole Teams</p>
            <PeoplePicker
              types={[SELECTOR_TYPES.TEAM]}
              placeholder="Add Team"
              disabled={busy}
              value={group.teams.map((team) => ({ type: SELECTOR_TYPES.TEAM, team }))}
              onChange={(selectors) => onSetTeams(selectors.map((s) => s.team))}
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-bold text-muted-foreground">
              Resolves to {group.memberIds.length} {group.memberIds.length === 1 ? "person" : "people"} today
            </p>
            {group.members.length === 0 ? (
              <p className="text-xs text-muted-foreground">Nobody yet.</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {group.members.map((m) => (
                  <li key={m.id} className="rounded-md bg-muted/50 px-2 py-0.5 text-xs text-foreground">
                    {m.name}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-foreground">Team chat</p>
              <p className="text-xs text-muted-foreground">
                {chatOn
                  ? "On. Everyone in this group finds it under Chats."
                  : "Off. Anything already said can still be read by the group."}
              </p>
            </div>
            <Switch aria-label={`Team chat for ${group.name}`} checked={chatOn} disabled={busy} onCheckedChange={onSetChat} />
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            {isArchived ? (
              <Button type="button" variant="outline" disabled={busy} onClick={onRestore}>
                <ArchiveRestore size={14} /> Restore
              </Button>
            ) : (
              <Button type="button" variant="outline" disabled={busy} onClick={onArchive}>
                <Archive size={14} /> Archive
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onDelete}
              className="text-destructive border-destructive/30 hover:bg-destructive/10"
            >
              <Trash2 size={14} /> Delete
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
