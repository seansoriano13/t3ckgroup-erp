import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import { SearchSelect } from "@/components/ui/SearchSelect";
import WarningLine from "@/components/ui/WarningLine";
import { retentionService } from "@/services/retentionService";
import { formatSorDate } from "@/utils/sorDate";
import { DateField } from "./SorField";

const FROM_COMMISSION = {
  waiting: "The client has not returned it yet.",
  partly_returned: "The client has returned part of it.",
  returned: "The client returned it",
  not_returned: "The client will not return the rest.",
};

/**
 * Retention money on one SOR (#1986): who collects it, and the day it was collected. Renders nothing until the
 * SOR has a Retention release date. `heading` is left off where the screen around it already says what it is.
 */
export default function RetentionMoney({ opportunityId, employees = [], heading = true }) {
  const queryClient = useQueryClient();
  const [collectedOn, setCollectedOn] = useState(() => format(new Date(), "yyyy-MM-dd"));

  const { data: retention = null } = useQuery({
    queryKey: ["sorRetention", opportunityId],
    queryFn: () => retentionService.getForSor(opportunityId),
    enabled: !!opportunityId,
  });

  const change = useMutation({
    mutationFn: (run) => run(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sorRetention", opportunityId] });
      queryClient.invalidateQueries({ queryKey: ["retentionList"] });
      queryClient.invalidateQueries({ queryKey: ["opportunityNotes", opportunityId] });
    },
    onError: (err) => toast.error(err.message),
  });

  if (!retention) return null;

  const { releaseDate, collector, dealOwnerId, open, holdState, canWrite, canCollect } = retention;
  const name = (employeeId) => change.mutate(() => retentionService.nameCollector(opportunityId, employeeId));
  const mark = (day) => change.mutate(() => retentionService.markCollected(opportunityId, day));
  const dealOwner = employees.find((e) => e.id === dealOwnerId);
  // The Deal Owner is suggested, so they come first in the list.
  const options = [
    ...(dealOwner ? [{ value: dealOwner.id, label: dealOwner.name, detail: "Deal Owner" }] : []),
    ...employees
      .filter((e) => e.id !== dealOwnerId)
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
      .map((e) => ({ value: e.id, label: e.name })),
  ];

  return (
    <section className="space-y-3" data-testid="retention-money">
      {heading && <p className="text-label font-bold tracking-widest text-muted-foreground uppercase">Retention money</p>}
      <div className="space-y-3 rounded-xl border border-border/70 bg-card/50 p-3">
        <p className="text-sm text-foreground">
          Can be collected on <span className="font-semibold">{formatSorDate(releaseDate)}</span>.
        </p>

        {open && canWrite ? (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-foreground">Who collects it?</p>
            <SearchSelect
              aria-label="Who collects it?"
              options={options}
              value={collector?.id ?? ""}
              onChange={name}
              placeholder="No one named"
              searchPlaceholder="Search by name"
              disabled={change.isPending}
            />
            <div className="flex flex-wrap gap-2">
              {!collector && dealOwner && (
                <Button type="button" variant="outline" size="sm" disabled={change.isPending} onClick={() => name(dealOwner.id)}>
                  Name {dealOwner.name} (Deal Owner)
                </Button>
              )}
              {collector && (
                <Button type="button" variant="ghost" size="sm" disabled={change.isPending} onClick={() => name(null)}>
                  Remove name
                </Button>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {collector ? <>Collected by <span className="font-semibold text-foreground">{collector.name}</span></> : "No one named"}
          </p>
        )}
        {open && collector?.left && <WarningLine>{collector.name} no longer works here. Name someone else.</WarningLine>}

        {holdState ? (
          <p className="text-sm text-muted-foreground">
            {FROM_COMMISSION[holdState]}
            {holdState === "returned" && retention.collectedOn ? ` on ${formatSorDate(retention.collectedOn)}.` : ""}{" "}
            Finance records this under Commission.
          </p>
        ) : retention.collectedOn ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-foreground">Collected on {formatSorDate(retention.collectedOn)}</p>
            {canCollect && (
              <Button type="button" variant="ghost" size="sm" disabled={change.isPending} onClick={() => mark(null)}>
                Not collected after all
              </Button>
            )}
          </div>
        ) : (
          canCollect && (
            <div className="flex flex-wrap items-end gap-2">
              <DateField label="Collected on" value={collectedOn} onChange={setCollectedOn} className="min-w-44 flex-1" />
              <Button type="button" variant="outline" disabled={!collectedOn || change.isPending} onClick={() => mark(collectedOn)}>
                Mark collected
              </Button>
            </div>
          )
        )}
      </div>
    </section>
  );
}
