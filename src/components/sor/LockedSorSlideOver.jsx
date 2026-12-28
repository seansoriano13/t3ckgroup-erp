import { Briefcase } from "lucide-react";
import { formatManilaDate } from "../../lib/manilaDate";
import SlideOver, { SlideOverBody } from "../ui/SlideOver";
import { Tooltip } from "../ui/Tooltip";
import SorCommission from "./commission/SorCommission";
import { RecordBackButton } from "@/components/record/recordBack";

const identity = ({ lockedSummary, commission }) => ({
  ref: lockedSummary?.sales_reference || commission?.sor?.sorNo || "SOR",
  title: lockedSummary?.project_title || commission?.sor?.projectTitle || "This SOR",
  subtitle: commission?.sor?.clientName,
});

const COMMISSION_ONLY_HELP = "You see this project's commission. The rest of the SOR is for the people working on it. If you need more, ask its Deal Owner to mention you in the notes.";

/**
 * ADR 0021 / #297: the closed window on an SOR for someone who cannot open it. A locked viewer gets the
 * summary and their own past visits (`myVisits`; null for someone who never had any access). On a won SOR
 * both also get its Commission view (#1905): `commission` is what commission_sor_view sent, absent when it
 * refused. No tabs, no chat, no edit, and so no "View Full Details". A slide-over like Quick View, since it
 * is a preview rather than a working surface.
 *
 * `lockedSummary` may still be loading (null); the panel opens on a placeholder identity meanwhile.
 */
export default function LockedSorSlideOver({ isOpen, onClose, opportunityId, lockedSummary, myVisits = [], commission = null }) {
  const isRestricted = !!lockedSummary?.is_restricted;

  return (
    <SlideOver
      record={isOpen ? { lockedSummary, commission } : null}
      icon={Briefcase}
      crumb="SORs"
      headerActions={() => <RecordBackButton />}
      identity={identity}
      onClose={onClose}
    >
      {() => (
        <SlideOverBody>
          {isRestricted && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/5 px-3 py-2.5 text-[13px] font-semibold text-amber-11">
              This stage is restricted.
            </div>
          )}

          <div>
            <p className="mb-1 text-label font-bold tracking-widest text-muted-foreground uppercase">Current Stage</p>
            <p className="text-sm font-semibold text-foreground">{lockedSummary?.current_stage_name || commission?.sor?.stage || "—"}</p>
          </div>

          {myVisits && (
            <div>
              <p className="mb-2 text-label font-bold tracking-widest text-muted-foreground uppercase">Your visits</p>
              {myVisits.length === 0 ? (
                <p className="text-sm text-muted-foreground/70">No visits recorded.</p>
              ) : (
                <ul className="space-y-2">
                  {myVisits.map((v) => (
                    <li
                      key={v.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-sm"
                    >
                      <span className="font-medium text-foreground">{v.flow_stages?.name || "Stage"}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {v.entered_at ? formatManilaDate(v.entered_at) : ""}
                        {v.left_at ? ` – ${formatManilaDate(v.left_at)}` : " – present"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {commission && (
            <section aria-label="Commission">
              <Tooltip content={COMMISSION_ONLY_HELP}>
                <h3 tabIndex={0} className="mb-3 w-fit rounded-sm text-label font-bold tracking-widest text-muted-foreground uppercase outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                  Commission
                </h3>
              </Tooltip>
              <SorCommission opportunityId={opportunityId} onClose={onClose} />
            </section>
          )}
        </SlideOverBody>
      )}
    </SlideOver>
  );
}
