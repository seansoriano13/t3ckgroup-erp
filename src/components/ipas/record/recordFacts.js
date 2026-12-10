// What the IPAS record window says about the IPAS above its sections: the one
// quiet line under the title and the headline pills. Pure, so the window and
// its tests read the same words.

import {
  IPAS_PRIORITY_LABELS,
  IPAS_PURPOSE_LABELS,
  IPAS_SOURCE_LABELS,
  IPAS_STATE_LABELS,
  IPAS_STATUS_LABELS,
} from "@/constants/ipas";
import { formatDate } from "@/utils/formatDate.js";
import { slipLinks } from "./slipLinks";

/** The one state badge: Open, Filed or Cancelled. */
export function ipasBadge(ipas) {
  return { label: IPAS_STATE_LABELS[ipas.state] ?? ipas.state, status: ipas.state };
}

/** "<PO> · raised 21 Oct 2026 by Ana Cruz" */
export function ipasLine(ipas) {
  const raised = `raised ${formatDate(ipas.created_at)}${ipas.creator?.name ? ` by ${ipas.creator.name}` : ""}`;
  return [ipas.po_number, raised].filter(Boolean).join(" · ");
}

/** The Status pill's words: the step, with "On-Hold ·" in front while the order is held (as on the list). */
const statusFact = (figures) => {
  const step = IPAS_STATUS_LABELS[figures?.status] ?? figures?.status ?? null;
  return step && figures?.onHold ? `On-Hold · ${step}` : step;
};

/**
 * The headline pills, in order. A fact with no value is left out by PropertyPills. `status` is merged
 * into the Status pill: the picker's options, onChange, footer and the guide beside it. `returnTo` is the
 * IPAS's own path, so Close on an SOR's PMS file lands back here. Each S0 number links to that SOR's PMS
 * file. The app cannot tell beforehand who may open it, so the link stays and the PMS page shows its own
 * "not found, or not yours to see" block to a reader who may not.
 */
export function ipasPills(ipas, figures, status = {}, returnTo = null) {
  return [
    { key: "entity", label: "Entity", value: ipas.entity },
    { key: "priority", label: "Priority", value: IPAS_PRIORITY_LABELS[ipas.priority] },
    { key: "source", label: "Source", value: IPAS_SOURCE_LABELS[ipas.source] },
    { key: "purpose", label: "Purpose", value: IPAS_PURPOSE_LABELS[ipas.purpose] },
    { key: "status", label: "Status", value: statusFact(figures), ...status },
    {
      key: "sor",
      label: "SOR",
      links: (ipas.sors ?? [])
        .filter((sor) => sor.salesReference)
        .map((sor) => ({
          key: sor.id,
          text: sor.salesReference,
          to: sor.id ? `/purchasing/pms/${sor.id}` : undefined,
          state: returnTo ? { returnTo: { path: returnTo } } : undefined,
        })),
    },
    // Every submitted Transmittal that carries this IPAS, each number opening its record window (#1646).
    { key: "transmittal", label: "Transmittal", links: slipLinks(ipas) },
  ];
}
