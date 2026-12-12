import { useLocation } from "react-router";
import { routeLabel } from "../../../lib/routeTitle";

// One line under each queue's title, so the queues no longer all read "Approval Center".
const DESCRIPTIONS = {
  "/approvals/all": "Everything waiting for your approval, in one list.",
  "/approvals/tasks": "Tasks waiting for your grade or your verification.",
  "/approvals/leaves": "Leave, Offset, overtime and undertime requests waiting for your decision.",
  "/approvals/meetings": "Activity requests waiting for your decision.",
  "/approvals/purchase-requests": "Purchase Requests waiting for your approval.",
  "/approvals/bid-decisions": "Bid Decisions waiting for your decision.",
  "/approvals/ipas": "IPAS sections waiting for your sign-off.",
  "/approvals/transmittals": "Transmittals waiting for you to check them.",
};

/** The queue's own name (the side menu's) and its one-line description. */
export function useQueueHeading() {
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, "");
  return { title: routeLabel(path), description: DESCRIPTIONS[path] };
}
