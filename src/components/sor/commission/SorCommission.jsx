import { useState } from "react";
import { useNavigate } from "react-router";
import { ArrowRight, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "../../../context/AuthContext";
import { Button } from "../../ui/button";
import Spinner from "../../ui/Spinner";
import { Tooltip } from "../../ui/Tooltip";
import { FULL_VIEW_WHO, OWN_AMOUNTS_ONLY, headNote } from "./commissionView";
import { ReleaseConditionList } from "./ReleaseConditions";
import { CycleFact, ReleaseDatesList, StillMissing } from "./ReleaseFacts";
import SorPositionHolders from "./SorPositionHolders";
import NegligenceCases from "./negligence/NegligenceCases";
import { useSorCommission } from "./useSorCommission";
import CommissionZoom from "./zoom/CommissionZoom";

/** Who holds what on this SOR and its own Department Allocation, for those who check or change it. */
function SetUp({ opportunityId, view, viewerId }) {
  const [open, setOpen] = useState(false);
  const { split } = view;
  return (
    <section aria-label="Positions on this SOR" className="border-t border-border/60 pt-3">
      <Button type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} className="-mx-2.5 h-9 gap-2 text-sm font-semibold">
        {split.canOverride ? "Change positions on this SOR" : "Positions on this SOR"}
        <ChevronDown className={cn("text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
      </Button>
      {open && (
        <>
          {view.fixed && <p className="pb-3 text-xs text-muted-foreground">This SOR&apos;s line is approved, so its amounts stay as they were. A change here counts only if the line is approved again.</p>}
          <SorPositionHolders opportunityId={opportunityId} breakdown={split} viewerId={viewerId} />
        </>
      )}
    </section>
  );
}

/**
 * The SOR window's Commission view (#1904): everything about one SOR's commission, for everyone who can
 * open the SOR. The database decides what each of them gets (ADR 0065), so nothing is hidden here.
 */
export default function SorCommission({ opportunityId, onClose }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data: view, error } = useSorCommission(opportunityId);

  if (error) return <p className="text-sm text-muted-foreground">{error.code === "42501" ? error.message : "Couldn't load the commission. Close this and try again."}</p>;
  if (!view) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner size="xs" /> Working out the commission…</div>;

  const { split, mine } = view;
  const setsUp = split && (split.canOverride || split.fullView);
  const own = split && [split.usesOwnDepartments && "Department Allocation", split.usesOwnHolders && "Position Holders"].filter(Boolean);
  const openReceipt = () => {
    onClose?.();
    navigate(`/sors/commission?record=${opportunityId}`);
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-4">
          <ReleaseDatesList view={view} className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-2 sm:flex sm:flex-wrap sm:gap-x-8">
            <CycleFact schedule={view.schedule} />
          </ReleaseDatesList>
          {/* The Commission page lists only SORs its reader has a share on, or all in the full view. */}
          {(split?.fullView || mine) && (
            <Button type="button" variant="outline" size="sm" onClick={openReceipt} className="shrink-0 max-sm:hidden">
              View in Commission <ArrowRight className="text-muted-foreground" />
            </Button>
          )}
        </div>
        <StillMissing view={view} />
      </div>

      <CommissionZoom key={opportunityId} view={view} viewerId={user?.id} />

      {split && !split.fullView && (
        <Tooltip content={FULL_VIEW_WHO}>
          <p tabIndex={0} className="w-fit rounded-sm text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            {split.departmentShares.some((d) => "amount" in d) ? [OWN_AMOUNTS_ONLY, headNote(split.departmentShares)].filter(Boolean).join(" ") : "You have no share on this SOR, so you see its percentages and no amounts."}
          </p>
        </Tooltip>
      )}
      {own?.length > 0 && !setsUp && <p className="text-xs text-muted-foreground">This SOR uses its own {own.join(" and ")}.</p>}

      <ReleaseConditionList opportunityId={opportunityId} data={view.conditions} className="border-t border-border/60 pt-3" />
      <NegligenceCases opportunityId={opportunityId} />
      {setsUp && <SetUp opportunityId={opportunityId} view={view} viewerId={user?.id} />}
    </div>
  );
}
