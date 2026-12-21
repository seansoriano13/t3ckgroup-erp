import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ArrowDown, ArrowUp, Pencil, Plus } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import PageLoading from "../ui/PageLoading";
import QueryError from "../ui/QueryError";
import StatusBadge from "../StatusBadge";
import EditValueDialog from "../ipas/EditValueDialog";
import { TYPE_NAME_MAX, isPickableType, requestTypeService } from "../../services/requestTypeService";
import { REQUEST_TYPES_KEY } from "../../hooks/useRequestTypes";
import { procurementQueueKey } from "../purchase-request/queryKeys";

/**
 * Settings > Purchasing > Request types: the types a Purchase Request is filed under. Add, rename, reorder and
 * switch off. Types are never deleted: one switched off is no longer offered for new requests and stays on the
 * requests that already use it. Purchasing access and Super Admins edit (the database decides).
 *
 * Project is the type of every request raised from an SOR. It can be renamed and moved, but it always stays on and
 * is never offered when someone opens a request by hand. Every other type is one a person picks when they open a
 * request without an SOR; the first one that is on is where the picker starts.
 */
export default function RequestTypesSettings() {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [renaming, setRenaming] = useState(null);

  const { data: types = [], isLoading, isError, refetch } = useQuery({
    queryKey: REQUEST_TYPES_KEY,
    queryFn: () => requestTypeService.list(),
  });

  // The Purchase Requests list shows each request's type by name, so a rename refreshes it too.
  const changed = () => {
    queryClient.invalidateQueries({ queryKey: REQUEST_TYPES_KEY });
    queryClient.invalidateQueries({ queryKey: procurementQueueKey });
  };
  const failed = (error) => toast.error(error?.message || "Could not save the type.");

  const add = useMutation({
    mutationFn: () => requestTypeService.add(label),
    onSuccess: (row) => {
      toast.success(`${row.label} added.`);
      setLabel("");
      changed();
    },
    onError: failed,
  });

  const rename = useMutation({
    mutationFn: ({ id, value }) => requestTypeService.rename(id, value),
    onSuccess: () => {
      toast.success("Renamed.");
      changed();
    },
    onError: failed,
  });

  const toggle = useMutation({
    mutationFn: ({ id, active }) => requestTypeService.setActive(id, active),
    onSuccess: (row) => {
      toast.success(row.active ? `${row.label} is offered again.` : `${row.label} switched off. Requests filed under it keep it.`);
      changed();
    },
    onError: failed,
  });

  const move = useMutation({
    mutationFn: ({ id, by }) => {
      const ids = types.map((t) => t.id);
      const from = ids.indexOf(id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= ids.length) return Promise.resolve();
      [ids[from], ids[to]] = [ids[to], ids[from]];
      return requestTypeService.reorder(ids);
    },
    onSuccess: changed,
    onError: failed,
  });

  const busy = add.isPending || toggle.isPending || move.isPending || rename.isPending;

  if (isLoading) return <PageLoading label="the types" />;
  if (isError) return <QueryError title="The types could not be loaded." onRetry={refetch} />;

  return (
    <div className="space-y-4" data-testid="request-types-settings">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Request types</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          The types a Purchase Request is filed under. Project is for requests raised from an SOR. The others are what
          people pick when they open a request without one; the first one that is on is where the picker starts.
        </p>
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && label.trim()) add.mutate();
        }}
      >
        <div className="flex-1">
          <Input
            value={label}
            maxLength={TYPE_NAME_MAX}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Add a type, like Office supplies"
            aria-label="New type"
          />
        </div>
        <Button type="submit" className="gap-1.5" disabled={busy || label.trim() === ""}>
          <Plus size={14} />
          Add
        </Button>
      </form>

      {/* An empty list says so, like the IPAS lists, instead of drawing an empty box that reads as a stray line. */}
      {types.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No types yet.</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {types.map((type, index) => (
            <li
              key={type.id}
              data-testid="request-type-row"
              // Same row as Request units: on a phone the arrows sit side by side, so each type takes one short line.
              className={`flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5 ${type.active ? "" : "bg-muted/30"}`}
            >
              <div className="flex shrink-0 sm:flex-col">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${type.label} up`}
                  disabled={busy || index === 0}
                  onClick={() => move.mutate({ id: type.id, by: -1 })}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${type.label} down`}
                  disabled={busy || index === types.length - 1}
                  onClick={() => move.mutate({ id: type.id, by: 1 })}
                >
                  <ArrowDown />
                </Button>
              </div>
              <span
                className={`min-w-0 flex-1 truncate text-[13px] font-medium ${
                  type.active ? "text-foreground" : "text-muted-foreground line-through"
                }`}
              >
                {type.label}
              </span>
              {!type.active && <StatusBadge theme="mauve" label="Off" />}
              {!isPickableType(type) && <StatusBadge theme="blue" label="SOR requests" />}
              <Button variant="ghost" size="icon-xs" aria-label={`Rename ${type.label}`} onClick={() => setRenaming(type)}>
                <Pencil />
              </Button>
              {/* Project stays on: every request raised from an SOR is filed under it. */}
              {isPickableType(type) ? (
                <Switch
                  size="sm"
                  checked={type.active}
                  disabled={busy}
                  aria-label={`${type.label} is offered`}
                  onCheckedChange={(active) => toggle.mutate({ id: type.id, active })}
                />
              ) : (
                <span className="w-7 shrink-0" aria-hidden="true" />
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">
        A type that is off is no longer offered for new requests, and stays on the requests that already use it.
        Renaming changes the name everywhere, old requests included. Types are never deleted. What a request can do
        still depends on whether it has an SOR, not on its type.
      </p>

      <EditValueDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title="Rename type"
        description="Every request filed under this type shows the new name."
        label="Name"
        initialValue={renaming?.label ?? ""}
        submitLabel="Rename"
        onSubmit={(value) => rename.mutateAsync({ id: renaming.id, value })}
      />
    </div>
  );
}
