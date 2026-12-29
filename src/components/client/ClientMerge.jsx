import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Button } from "../ui/button";
import ConfirmDialog from "../ui/ConfirmDialog";
import SectionHeader from "../ui/SectionHeader";
import { SearchSelect } from "../ui/SearchSelect";
import { clientService } from "../../services/clientService";

const sors = (n) => `${n} ${n === 1 ? "SOR" : "SORs"}`;

/**
 * Two records for one client (#1987), for a Super Admin: the ones whose names look alike, and any other by
 * search. Merging moves the other record's SORs here.
 */
export default function ClientMerge({ company, duplicates }) {
  const queryClient = useQueryClient();
  // The record to move here, or `{}` while one is still to be picked.
  const [from, setFrom] = useState(null);
  const [picking, setPicking] = useState(false);

  const { data: options = [] } = useQuery({
    queryKey: ["clientOptions"],
    queryFn: () => clientService.getOptions(),
    enabled: picking,
  });

  const close = () => {
    setFrom(null);
    setPicking(false);
  };

  const merge = useMutation({
    // The record travels with the call: the confirmation closes, and clears `from`, before the answer comes.
    mutationFn: (other) => clientService.merge(other.id, company.id),
    onSuccess: (_, other) => {
      toast.success(`${other.name} was merged into ${company.name}.`);
      close();
      queryClient.invalidateQueries({ queryKey: ["clientPage"] });
      queryClient.invalidateQueries({ queryKey: ["clientOptions"] });
      queryClient.invalidateQueries({ queryKey: ["opportunities"] });
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <section className="space-y-3">
      <SectionHeader title={duplicates.length ? "May be the same client" : "Same client twice?"}>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setPicking(true);
            setFrom({});
          }}
        >
          Merge another record
        </Button>
      </SectionHeader>
      {duplicates.length > 0 && (
        <ul className="divide-y divide-border">
          {duplicates.map((other) => (
            <li key={other.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 text-sm font-semibold break-words text-foreground">
                {other.name}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {sors(other.sorCount)}
                  {other.odooPartnerId ? " · from Odoo" : ""}
                </span>
              </span>
              <Button variant="outline" size="sm" onClick={() => setFrom(other)}>
                Merge into this one
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={from !== null}
        onOpenChange={(open) => !open && close()}
        title={from?.id ? `Merge ${from.name} into ${company.name}?` : `Merge into ${company.name}`}
        description="Its SORs move to this client, and its old address opens this page. This cannot be undone."
        confirmLabel="Merge"
        tone="destructive"
        confirmDisabled={!from?.id || merge.isPending}
        onConfirm={() => merge.mutate(from)}
      >
        {picking && (
          <SearchSelect
            aria-label="Record to merge"
            placeholder="Choose the record to merge"
            searchPlaceholder="Search clients"
            value={from?.id ?? null}
            onChange={(id) => {
              const chosen = options.find((o) => o.id === id);
              setFrom({ id, name: chosen.name });
            }}
            options={options
              .filter((o) => o.id !== company.id)
              .map((o) => ({
                value: o.id,
                label: o.name,
                detail: `${sors(o.sor_count)}${o.odoo_partner_id ? " · from Odoo" : ""}`,
              }))}
          />
        )}
      </ConfirmDialog>
    </section>
  );
}
