import { ReceiptText } from "lucide-react";

import { Button } from "../ui/button";
import SectionHeader from "../ui/SectionHeader";
import StatusBadge from "../StatusBadge";
import { useAuth } from "../../context/AuthContext";
import { getPermissionContext, canReadIpas, transmittalListsOf } from "../../utils/permissions";
import { standingLabel } from "../../utils/orderStanding";
import { pluralize } from "../../utils/plural";
import { IPAS_PURPOSE_LABELS, ipasSectionNo } from "../../constants/ipas";
import { ORDER_OWNER_LABELS } from "../../constants/orderMonitoring";
import IpasStateBadge from "./IpasStateBadge";
import IpasStatusPill from "./IpasStatusPill";
import { LandedCostMark } from "../costing/LandedCost";
import { formatPHP } from "../../constants/sor";
import { shortDay } from "../../utils/ipasSummary";
import IpasComplianceLine from "./IpasComplianceLine";
import { isOnTheWay } from "../../utils/expectedArrival";
import { useIpasSorSummaries } from "./useIpasSorSummaries";

/** Opens the full IPAS in its own tab, so the SOR stays where it is. */
const openIpas = (id) => window.open(`/purchasing/ipas/${id}`, "_blank", "noopener");

/** A row that names a Transmittal opens that slip, as the Dashboard does (#588). */
const openSlip = (id) => window.open(`/purchasing/transmittals/${id}`, "_blank", "noopener");

function SummaryRow({ summary, canOpen }) {
  const { user } = useAuth();
  const lists = transmittalListsOf(getPermissionContext(user));
  return (
    <div className="space-y-2.5 rounded-xl border border-border/70 bg-card/50 px-4 py-3" data-testid="ipas-summary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground">
            <span>{summary.number}</span>
            <IpasStateBadge state={summary.state} />
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[summary.poNumber, summary.supplier, IPAS_PURPOSE_LABELS[summary.purpose]].filter(Boolean).join(" · ")}
          </p>
        </div>
        {canOpen && (
          <Button type="button" variant="outline" size="sm" onClick={() => openIpas(summary.id)}>
            Open IPAS
          </Button>
        )}
      </div>

      {summary.nextThing && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid="ipas-next-thing">
          {summary.nextSlip?.id ? (
            <Button
              type="button"
              variant="link"
              onClick={() => openSlip(summary.nextSlip.id)}
              className="h-auto min-w-0 shrink whitespace-normal p-0 text-left text-xs font-medium text-foreground underline"
            >
              {standingLabel({ label: summary.nextThing, list: summary.nextList }, lists)}
            </Button>
          ) : (
            <span className="font-medium text-foreground">
              {standingLabel({ label: summary.nextThing, list: summary.nextList }, lists)}
            </span>
          )}
          {summary.owner && (
            <span className="text-muted-foreground">· {ORDER_OWNER_LABELS[summary.owner] ?? summary.owner}</span>
          )}
          {summary.daysWaiting !== null && summary.daysWaiting !== undefined && (
            <span className="text-muted-foreground">
              · {pluralize(summary.daysWaiting, "day")} waiting
            </span>
          )}
          {summary.late && <StatusBadge theme="red">Late</StatusBadge>}

        </p>
      )}

      {(summary.status || summary.directDelivery) && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid="ipas-summary-status">
          <span className="font-semibold text-muted-foreground">Status</span>
          <IpasStatusPill status={summary.status} onHold={summary.onHold} />
          {summary.statusReachedOn && (
            <span className="tabular-nums text-muted-foreground" data-testid="ipas-summary-status-day">
              · {shortDay(summary.statusReachedOn)}
            </span>
          )}
          {summary.directDelivery && <span className="text-muted-foreground">· Direct delivery to client</span>}
        </p>
      )}

      {(summary.expectedOn || isOnTheWay(summary)) && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs" data-testid="ipas-summary-expected">
          <span className="font-semibold text-muted-foreground">Expected</span>
          <span className="tabular-nums text-foreground">{summary.expectedOn ? shortDay(summary.expectedOn) : "No date"}</span>
        </p>
      )}

      <IpasComplianceLine view={summary.compliance} withNote={false} testId="ipas-summary-compliance" />

      <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        <div className="flex items-baseline gap-2">
          <dt className="text-muted-foreground">Costing</dt>
          <dd className="font-medium text-foreground">{summary.computationLabel}</dd>
        </div>
        {summary.landedCost && (
          <div className="flex items-baseline gap-2" data-testid="ipas-summary-landed-cost">
            <dt className="text-muted-foreground">Landed Cost</dt>
            <dd className="flex items-center gap-2 font-medium text-foreground tabular-nums">
              {summary.landedCost.mark === "unavailable" ? (
                "Not yet available"
              ) : (
                <>
                  {formatPHP(summary.landedCost.total)}
                  <LandedCostMark mark={summary.landedCost.mark} />
                </>
              )}
            </dd>
          </div>
        )}
        {summary.signoffs.map((section) => (
          <div key={section.section} className="flex items-baseline gap-2">
            <dt className="text-muted-foreground">
              Section {ipasSectionNo(section.section)} · {section.name}
            </dt>
            <dd className="font-medium text-foreground">
              {section.steps
                .filter((step) => step.done)
                .map((step) => step.label)
                .join(", ") || "Not started"}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The IPAS section of an SOR (#249): each Project IPAS naming it, as a summary
 * (number, PO, supplier, state, the IPAS Status and its day, costing and sign-off
 * progress). Never payments, charges, bank details or Landed Cost: the database
 * returns none of those to this reader.
 *
 * Renders nothing when no IPAS names the SOR or the viewer may not read the
 * SOR. A row opens the full IPAS only for someone who can read every IPAS;
 * everyone else only reads the summary.
 *
 * Self-contained: the PMS page takes `ipas_summaries_for_sor` over in build
 * step 5 and can render this section as it is.
 */
export default function IpasSorSection({ opportunityId }) {
  const { user } = useAuth();
  const { data: summaries } = useIpasSorSummaries(opportunityId);
  if (!summaries || summaries.length === 0) return null;
  const canOpen = canReadIpas(getPermissionContext(user));

  return (
    <section className="space-y-3" aria-label="IPAS">
      <SectionHeader
        title={
          <>
            <ReceiptText size={16} aria-hidden="true" />
            IPAS
          </>
        }
        className="pb-2"
      />
      <div className="space-y-2">
        {summaries.map((summary) => (
          <SummaryRow key={summary.id} summary={summary} canOpen={canOpen} />
        ))}
      </div>
    </section>
  );
}
