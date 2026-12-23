import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import ModalShell from "@/components/ui/ModalShell";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { SelectField } from "@/components/ui/SelectField";
import { APPLICANT_KINDS, APPLICANT_KIND_LABELS } from "@/constants/accreditation";
import { accreditationService } from "@/services/accreditationService";

const KIND_OPTIONS = APPLICANT_KINDS.map((value) => ({ value, label: APPLICANT_KIND_LABELS[value] }));
const EMPTY_ROW = { picked: false, email: "", kind: "supplier" };
const validEmail = (email) => /^[^@\s]+@[^@\s]+$/.test(email.trim());

/** The body mounts with the dialog, so each opening reads the list afresh. */
function BatchForm({ onClose }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState({});
  const { data: suppliers, isPending, isError, refetch } = useQuery({
    queryKey: accreditationKeys.batchCandidates,
    queryFn: accreditationService.batchCandidates,
    gcTime: 0,
  });
  const send = useMutation({
    mutationFn: accreditationService.inviteBatch,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accreditationKeys.list }),
  });

  const rowOf = (id) => rows[id] ?? EMPTY_ROW;
  const set = (id, patch) => setRows((prev) => ({ ...prev, [id]: { ...EMPTY_ROW, ...prev[id], ...patch } }));
  const picked = (suppliers ?? []).filter((s) => rowOf(s.odoo_supplier_id).picked);
  const ready = picked.length > 0 && picked.every((s) => validEmail(rowOf(s.odoo_supplier_id).email));
  const submit = () =>
    send.mutate(
      picked.map(({ odoo_supplier_id }) => {
        const { email, kind } = rowOf(odoo_supplier_id);
        return { odoo_supplier_id, email: email.trim(), kind };
      }),
    );
  const made = send.data?.invited;

  return (
    <ModalShell
      open
      onOpenChange={(next) => !next && onClose()}
      crumbs={["Accreditations", "Batch invite"]}
      dirty={!send.data && Object.keys(rows).length > 0}
      discardWhat="invites"
      cancelLabel={send.data ? "Close" : "Cancel"}
      actions={
        send.data ? null : (
          <Button disabled={!ready || send.isPending} onClick={submit}>
            {send.isPending ? "Inviting…" : picked.length === 1 ? "Invite 1 supplier" : `Invite ${picked.length} suppliers`}
          </Button>
        )
      }
    >
      {send.data ? (
        <div className="space-y-2 text-sm">
          <p className="text-foreground">
            {made} {made === 1 ? "invite" : "invites"} made. Each has its invite email queued.
          </p>
          {send.data.skipped.length > 0 && (
            <div className="text-muted-foreground">
              <p>Skipped, already invited:</p>
              <ul>
                {send.data.skipped.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {isPending && <PageLoading label="suppliers" />}
          {isError && <QueryError title="The suppliers could not be loaded." onRetry={refetch} />}
          {suppliers?.length === 0 && (
            <p className="text-sm text-muted-foreground">Every supplier on an IPAS has already been invited.</p>
          )}
          <ul className="divide-y divide-border">
            {(suppliers ?? []).map(({ odoo_supplier_id: id, name }) => (
              <li key={id} className="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_13rem] sm:items-center">
                <div className="flex min-w-0 items-center gap-2">
                  <Checkbox aria-label={name} checked={rowOf(id).picked} onCheckedChange={(on) => set(id, { picked: Boolean(on) })} />
                  <span className="break-words text-sm text-foreground">{name}</span>
                </div>
                <Input
                  type="email"
                  aria-label={`Email for ${name}`}
                  placeholder="Email"
                  value={rowOf(id).email}
                  onChange={(e) => set(id, { email: e.target.value })}
                />
                <SelectField
                  aria-label={`Kind for ${name}`}
                  options={KIND_OPTIONS}
                  value={rowOf(id).kind}
                  onChange={(kind) => set(id, { kind })}
                />
              </li>
            ))}
          </ul>
          {send.error && (
            <p role="alert" className="text-sm font-semibold text-destructive">
              {send.error.message}
            </p>
          )}
        </div>
      )}
    </ModalShell>
  );
}

/** Invite the suppliers already on IPAS records (#1555): pick them, give each an email and a kind. */
export default function BatchInviteDialog({ open, onOpenChange }) {
  return open ? <BatchForm onClose={() => onOpenChange(false)} /> : null;
}
