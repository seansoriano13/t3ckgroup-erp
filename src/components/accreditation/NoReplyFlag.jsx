import StatusBadge from "@/components/StatusBadge";
import { Tooltip } from "@/components/ui/Tooltip";
import { STATUS_THEME } from "@/constants/statusTheme";
import { NO_REPLY_DAYS as DAYS, hasNoReply } from "./noReply";

/**
 * Shown to reviewers on a Returned application the supplier has not re-sent for 60 days (#1553).
 * A flag only: nothing closes on its own.
 */
export default function NoReplyFlag({ application }) {
  if (!hasNoReply(application)) return null;
  return (
    <Tooltip content={`Returned ${DAYS} days ago or more and not re-sent. Nothing closes on its own.`}>
      <span className="inline-flex">
        <StatusBadge label={`No reply for ${DAYS} days`} theme={STATUS_THEME.AMBER} />
      </span>
    </Tooltip>
  );
}
