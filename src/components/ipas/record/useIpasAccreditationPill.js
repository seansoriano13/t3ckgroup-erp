import { useQuery } from "@tanstack/react-query";

import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { accreditationService } from "@/services/accreditationService";
import { formatDateOnly } from "@/utils/formatDate";

const WARNING_ONLY = "A warning only: nothing is blocked.";

const STATES = {
  accredited: {
    label: "Accredited",
    why: ({ until }) => (until ? `Valid until ${until}.` : "This supplier's accreditation is approved."),
  },
  expired: {
    label: "Expired",
    why: ({ until, renewing }) => {
      if (renewing) return `The accreditation ran out. A renewal is being checked. ${WARNING_ONLY}`;
      return `${until ? `The accreditation ran out on ${until}.` : "The accreditation ran out."} ${WARNING_ONLY}`;
    },
  },
  not_accredited: {
    label: "Not accredited",
    why: () => `This supplier has no approved accreditation. ${WARNING_ONLY}`,
  },
};

/**
 * The supplier's accreditation as a property pill of the IPAS record (#1552), or null. No Odoo
 * supplier, or a lookup that has not answered, shows nothing: an error must never read as Not accredited.
 */
export function useIpasAccreditationPill(ipas) {
  const supplierId = ipas?.odoo_copy?.supplier?.id;
  const { data } = useQuery({
    queryKey: accreditationKeys.ipasBadge(ipas?.id, supplierId),
    queryFn: () => accreditationService.ipasBadge(ipas.id),
    enabled: Boolean(supplierId),
  });
  const state = STATES[data?.state];
  if (!state) return null;

  const pill = {
    label: "Accreditation",
    tooltip: state.why({ until: formatDateOnly(data.valid_until), renewing: data.renewing }),
  };
  // Those who may read the application open it from the pill.
  if (!data.accreditation_id) return { ...pill, value: state.label };
  return {
    ...pill,
    links: [
      {
        text: state.label,
        to: `/purchasing/accreditations/${data.accreditation_id}`,
        state: { returnTo: { path: `/purchasing/ipas/${ipas.id}` } },
      },
    ],
  };
}
