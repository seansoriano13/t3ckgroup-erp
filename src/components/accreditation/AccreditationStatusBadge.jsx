import StatusBadge from "@/components/StatusBadge";
import { ACCREDITATION_STATUS_LABELS, ACCREDITATION_STATUS_THEMES } from "@/constants/accreditation";

export default function AccreditationStatusBadge({ status }) {
  return <StatusBadge label={ACCREDITATION_STATUS_LABELS[status]} theme={ACCREDITATION_STATUS_THEMES[status]} />;
}
