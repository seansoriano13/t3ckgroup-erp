import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { negligenceService } from "../../../../services/negligenceService";
import StatusBadge from "../../../StatusBadge";
import { Button } from "../../../ui/button";
import ModalShell from "../../../ui/ModalShell";
import { formatContractDate } from "../commissionView";
import FileCaseDialog from "./FileCaseDialog";
import NegligenceCase from "./NegligenceCase";
import { caseAbout, caseBadge, levelLabel } from "./negligenceView";

/**
 * The Negligence Cases of one SOR (#1909), in its Commission view: those the viewer may read, and a way to
 * file one for HR and heads. Anyone else gets an empty answer from the database, and so nothing is drawn:
 * no heading and no count.
 */
export default function NegligenceCases({ opportunityId }) {
  const [openId, setOpenId] = useState(null);
  const [filing, setFiling] = useState(false);
  const { data } = useQuery({
    queryKey: ["negligenceCases", opportunityId],
    queryFn: () => negligenceService.getForSor(opportunityId),
    enabled: !!opportunityId,
    retry: false,
  });
  if (!data || (data.cases.length === 0 && data.files.length === 0)) return null;

  return (
    <section aria-label="Negligence Cases" className="space-y-1 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-foreground">Negligence Cases</h4>
        {data.files.length > 0 && (
          <Button type="button" variant="outline" size="sm" onClick={() => setFiling(true)}>
            <Plus /> File a case
          </Button>
        )}
      </div>
      {data.cases.length === 0 ? (
        <p className="text-xs text-muted-foreground">None that you can see.</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {data.cases.map((c) => (
            <li key={c.id}>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setOpenId(c.id)}
                className="-mx-2.5 h-auto w-[calc(100%+1.25rem)] justify-between gap-3 px-2.5 py-2.5 text-left font-normal whitespace-normal"
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">Case about {caseAbout(c)}</span>
                    <span className="block text-xs text-muted-foreground">
                      {c.department} · {levelLabel(c.level)} · happened {formatContractDate(c.happenedOn)}
                    </span>
                  </span>
                  <StatusBadge {...caseBadge(c.status, c.level)} />
                </span>
                <ChevronRight className="text-muted-foreground" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {filing && <FileCaseDialog opportunityId={opportunityId} departments={data.files} onClose={() => setFiling(false)} />}
      <ModalShell
        open={!!openId}
        onOpenChange={(next) => !next && setOpenId(null)}
        layer="dialog"
        badge="C"
        title="Negligence Case"
        crumbs={["Commission", "Negligence Case"]}
        cancelLabel="Close"
        escLabel="to close"
        bodyClassName="overflow-y-auto p-4 sm:p-6"
      >
        {openId && <NegligenceCase caseId={openId} />}
      </ModalShell>
    </section>
  );
}
