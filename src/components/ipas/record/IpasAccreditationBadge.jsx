import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import StatusBadge from "@/components/StatusBadge";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { Tooltip } from "@/components/ui/Tooltip";
import { STATUS_THEME } from "@/constants/statusTheme";
import { accreditationService } from "@/services/accreditationService";
import { formatDateOnly } from "@/utils/formatDate";

const WARNING_ONLY = "A warning only: nothing is blocked.";

const STATES = {
  accredited: {
    label: "Accredited",
    theme: STATUS_THEME.GREEN,
    why: (until) => (until ? `Valid until ${until}.` : "This supplier's accreditation is approved."),
  },
  expired: {
    label: "Expired",
    theme: STATUS_THEME.RED,
    why: (until) => `${until ? `The accreditation ran out on ${until}.` : "The accreditation ran out."} ${WARNING_ONLY}`,
  },
  not_accredited: {
    label: "Not accredited",
    theme: STATUS_THEME.ORANGE,
    why: () => `This supplier has no approved accreditation. ${WARNING_ONLY}`,
  },
};

/**
 * The supplier's accreditation beside the IPAS's state badge (#1552). No Odoo supplier, or a lookup
 * that has not answered, shows nothing: an error must never read as Not accredited.
 */
export default function IpasAccreditationBadge({ ipas }) {
  const supplierId = ipas.odoo_copy?.supplier?.id;
  const { data } = useQuery({
    queryKey: accreditationKeys.ipasBadge(ipas.id, supplierId),
    queryFn: () => accreditationService.ipasBadge(ipas.id),
    enabled: Boolean(supplierId),
  });
  const state = STATES[data?.state];
  if (!state) return null;

  const badge = <StatusBadge label={state.label} theme={state.theme} />;
  return (
    <Tooltip content={state.why(formatDateOnly(data.valid_until))}>
      {data.accreditation_id ? (
        <Link
          to={`/purchasing/accreditations/${data.accreditation_id}`}
          state={{ returnTo: { path: `/purchasing/ipas/${ipas.id}` } }}
          className="inline-flex min-w-0 rounded-full"
        >
          {badge}
        </Link>
      ) : (
        <span className="inline-flex min-w-0">{badge}</span>
      )}
    </Tooltip>
  );
}
