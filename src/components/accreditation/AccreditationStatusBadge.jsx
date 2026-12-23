import StatusBadge from "@/components/StatusBadge";
import { accreditationState } from "@/constants/accreditation";

/** `application` is `{ status, invite }`. */
export default function AccreditationStatusBadge({ application }) {
  const { label, theme } = accreditationState(application);
  return <StatusBadge label={label} theme={theme} />;
}
