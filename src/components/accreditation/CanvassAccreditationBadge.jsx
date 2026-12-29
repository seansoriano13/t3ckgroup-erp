import StatusBadge from "@/components/StatusBadge";
import { accreditationWord } from "@/utils/accreditationState";

/**
 * A Canvass supplier's accreditation, only once a paper has passed its date (#2001): Expired, or
 * Renewing while the new papers are checked. A warning only: nothing is blocked.
 */
export default function CanvassAccreditationBadge({ accreditation }) {
  if (accreditation?.state !== "expired") return null;
  const { renewing } = accreditation;
  return (
    <div data-testid="past-accreditation">
      <StatusBadge
        label={renewing ? accreditationWord(accreditation) : "Accreditation expired"}
        theme={renewing ? "amber" : "red"}
        title={renewing ? "Accreditation: new papers were sent and are being checked." : "Accreditation: a warning only."}
      />
    </div>
  );
}
