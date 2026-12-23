import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";

import CanvassSupplierField from "@/components/CanvassSupplierField";
import InviteLinkField from "@/components/accreditation/InviteLinkField";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import ModalShell from "@/components/ui/ModalShell";
import { SelectField } from "@/components/ui/SelectField";
import { APPLICANT_KINDS, APPLICANT_KIND_LABELS, validEmail } from "@/constants/accreditation";
import { accreditationService } from "@/services/accreditationService";

const EMPTY = { kind: "supplier", companyName: "", email: "", odooSupplierId: null };
const KIND_OPTIONS = APPLICANT_KINDS.map((value) => ({ value, label: APPLICANT_KIND_LABELS[value] }));

/**
 * Invite a supplier: one picked from Odoo (which records its Odoo id), or a new one typed by name.
 * Once made, the link is shown to copy and send, with the way to its application, which keeps it.
 */
export default function NewInviteDialog({ open, onOpenChange }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState(EMPTY);
  const create = useMutation({
    mutationFn: () => accreditationService.createInvite(form),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accreditationKeys.list }),
  });
  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));
  const ready = form.companyName.trim() !== "" && validEmail(form.email);

  const change = (next) => {
    if (!next) {
      setForm(EMPTY);
      create.reset();
    }
    onOpenChange(next);
  };

  return (
    <ModalShell
      open={open}
      onOpenChange={change}
      crumbs={["Accreditations", "Invite a supplier"]}
      dirty={!create.data && (form.companyName !== "" || form.email !== "")}
      discardWhat="invite"
      cancelLabel={create.data ? "Close" : "Cancel"}
      actions={
        create.data ? (
          <Button
            onClick={() => {
              const id = create.data.accreditation_id;
              change(false);
              navigate(`/purchasing/accreditations/${id}`);
            }}
          >
            Open application
          </Button>
        ) : (
          <Button disabled={!ready || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? "Creating…" : "Create invite"}
          </Button>
        )
      }
    >
      {create.data ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Invite made for {form.companyName}. The link is queued to be emailed to {form.email.trim()}. You can also
            copy it and send it yourself.
          </p>
          <InviteLinkField token={create.data.token} />
          <p className="text-sm text-muted-foreground">
            The application is now in the Accreditations list. You can copy this link from there again any time.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <CanvassSupplierField
            card
            label="Company name"
            placeholder="Type a name, or pick one from Odoo"
            value={form.companyName}
            onTyped={(companyName) => set({ companyName, odooSupplierId: null })}
            onPicked={(supplier) => set({ companyName: supplier.name, odooSupplierId: supplier.id })}
          />
          <Input label="Email" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          <SelectField label="Kind" options={KIND_OPTIONS} value={form.kind} onChange={(kind) => set({ kind })} />
          {create.error && (
            <p role="alert" className="text-sm font-semibold text-destructive">
              {create.error.message}
            </p>
          )}
        </div>
      )}
    </ModalShell>
  );
}
