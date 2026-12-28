/**
 * Centralized status constants to prevent magic string bugs
 * and ensure consistency across the task and sales modules.
 */

import {
  PROCUREMENT_LABEL_THEME,
  PROCUREMENT_OUTCOME_THEME,
} from "./procurement";
import { STATUS_THEME } from "./statusTheme";

export const TASK_STATUS = {
  INCOMPLETE: "INCOMPLETE",
  AWAITING_APPROVAL: "AWAITING APPROVAL",
  COMPLETE: "COMPLETED", // Migrated: was "COMPLETE" → now "COMPLETED"
  NOT_APPROVED: "NOT APPROVED", // Standardized to match database string
  DELETED: "DELETED",
  // Off everyone's list while the SOR is away from the Stage that made it.
  ON_HOLD: "ON_HOLD",
  CANCELLED: "CANCELLED",
};

// What no task list, count or badge shows: cancelled, or held while the SOR is
// away from the Stage that made it. PostgREST `in` list syntax.
export const HIDDEN_TASK_STATUS_FILTER = `(${TASK_STATUS.DELETED},${TASK_STATUS.ON_HOLD})`;

// A Group Task's own lifecycle (`committee_tasks.status`) and each member's
// part of it (`committee_task_members.status`), as `groupTaskService` writes
// them — kept apart from TASK_STATUS because an individual task never passes
// through the HR hand-off.
export const GROUP_TASK_STATUS = {
  ACTIVE: "ACTIVE",
  // Every member is done and the Evaluator has not rated yet.
  AWAITING_EVALUATION: "AWAITING_EVALUATION",
  HR_PENDING: "HR_PENDING",
  HR_VERIFIED: "HR_VERIFIED",
  CANCELLED: "CANCELLED",
  ON_HOLD: "ON_HOLD",
};

// On hold stays in the list: its own tab shows it, every other view leaves it out.
export const HIDDEN_GROUP_TASK_STATUS_FILTER = `(${GROUP_TASK_STATUS.CANCELLED})`;

export const GROUP_MEMBER_STATUS = {
  PENDING: "PENDING",
  DONE: "DONE",
};

export { STATUS_THEME } from "./statusTheme";

// Map each task status to a consistent color theme
export const TASK_STATUS_THEME = {
  [TASK_STATUS.COMPLETE]: STATUS_THEME.GREEN,
  [TASK_STATUS.INCOMPLETE]: STATUS_THEME.AMBER,
  [TASK_STATUS.AWAITING_APPROVAL]: STATUS_THEME.BLUE,
  [TASK_STATUS.NOT_APPROVED]: STATUS_THEME.RED,
  [TASK_STATUS.DELETED]: STATUS_THEME.MAUVE,
  [TASK_STATUS.ON_HOLD]: STATUS_THEME.MAUVE,
  [TASK_STATUS.CANCELLED]: STATUS_THEME.RED,
  [GROUP_TASK_STATUS.AWAITING_EVALUATION]: STATUS_THEME.AMBER,
};

// Sales Opportunity Registration pipeline (Annex C.3).
// Early discovery stages read as neutral, active pursuit as blue, secured work
// as violet/orange, and terminal outcomes as green or red.
export const OPPORTUNITY_STATUS_THEME = {
  LEAD: STATUS_THEME.MAUVE,
  QUALIFIED: STATUS_THEME.AMBER,
  PROPOSAL_SUBMITTED: STATUS_THEME.BLUE,
  // #930: these two were missing and read as mauve; they take the color they are seeded with.
  FOR_BIDDING: STATUS_THEME.AMBER,
  BID_SUBMITTED: STATUS_THEME.BLUE,
  NEGOTIATION: STATUS_THEME.VIOLET,
  AWARDED: STATUS_THEME.GREEN,
  PAYMENT_VERIFICATION: STATUS_THEME.AMBER,
  PO_RECEIVED: STATUS_THEME.GREEN,
  PROJECT_DELIVERY: STATUS_THEME.ORANGE,
  COLLECTION: STATUS_THEME.ORANGE,
  CLOSED_WON: STATUS_THEME.GREEN,
  RETENTION: STATUS_THEME.VIOLET,
  CLOSED_LOST: STATUS_THEME.RED,
};

// IPAS (Integrated Purchasing & Shipping): its lifecycle, sign-off, filing and
// Landed Cost words, and the done / now / waiting ladder the record page draws
// on its chain and section rows. Keys are the stored values upper-cased, as
// getStatusTheme looks them up. A cancelled IPAS reads like every other
// cancelled thing (red, from TASK_STATUS_THEME); it has no key of its own.
export const IPAS_STATUS_THEME = {
  // ipas.state
  OPEN: STATUS_THEME.AMBER,
  FILED: STATUS_THEME.GREEN,
  // Sign-off status of a section (utils/ipasSignoffs SIGNOFF_STATUS).
  NOT_PREPARED: STATUS_THEME.MAUVE,
  AWAITING_APPROVAL: STATUS_THEME.AMBER,
  APPROVED: STATUS_THEME.GREEN,
  // Filing (FILING_STATUS): FILED is above.
  WAITING: STATUS_THEME.MAUVE,
  READY: STATUS_THEME.AMBER,
  IN_PROGRESS: STATUS_THEME.AMBER,
  // Landed Cost (IPAS_LANDED_COST_STATUS). Not "UNAVAILABLE": that is a
  // procurement outcome and reads red there.
  PROVISIONAL: STATUS_THEME.AMBER,
  FINAL: STATUS_THEME.GREEN,
  NOT_AVAILABLE: STATUS_THEME.MAUVE,
  // The IPAS Status steps (ADR 0054, spec #1151), set by hand. DONE is below; a
  // DELIVERED step reads the Procurement outcome's colour (also green).
  ORDER_DRAFT: STATUS_THEME.MAUVE,
  ORDERED: STATUS_THEME.BLUE,
  FOR_PAYMENT: STATUS_THEME.AMBER,
  IN_PRODUCTION: STATUS_THEME.VIOLET,
  READY_FOR_SHIPMENT: STATUS_THEME.VIOLET,
  SHIPPED: STATUS_THEME.TEAL,
  IN_TRANSIT: STATUS_THEME.TEAL,
  CUSTOMS: STATUS_THEME.RED,
  LOCAL_HUB: STATUS_THEME.ORANGE,
  OUT_FOR_DELIVERY: STATUS_THEME.ORANGE,
  DELIVERED: STATUS_THEME.GREEN,
  // The record page's progress ladder (record/statePalette.js) and the SOR
  // summary's tracks: done, the one thing that is next, partly done, ended with a no, not yet.
  DONE: STATUS_THEME.GREEN,
  CURRENT: STATUS_THEME.AMBER,
  PARTIAL: STATUS_THEME.AMBER,
  ENDED: STATUS_THEME.RED,
};

// "My Requests" stage ladder (issue #158, #160): submitted -> waiting on a
// named head -> with HR -> decided -> printed. Colored by `tone` rather than
// by `key`, since DECIDED alone covers three different outcomes (approved,
// withdrawn, declined) that must not all read as the same color. Kept
// separate from getStatusTheme below, whose keys are raw `status` column
// values shared across unrelated domains (tasks, opportunities) — a stage is
// a distinct, derived concept (see utils/requestStage.js) and shouldn't be
// matched by coincidence against those.
export const REQUEST_STAGE_TONE_THEME = {
  progress: STATUS_THEME.AMBER,
  positive: STATUS_THEME.GREEN,
  negative: STATUS_THEME.RED,
  neutral: STATUS_THEME.MAUVE,
};

export const getRequestStageTheme = (tone) =>
  REQUEST_STAGE_TONE_THEME[tone] || STATUS_THEME.MAUVE;

// Helper function to get theme
export const getStatusTheme = (status) => {
  // Already guarded against null; a non-string (a stray grade or enum id) would
  // otherwise throw and take the whole task list down with it.
  const safeStatus = String(status ?? "").toUpperCase();

  if (TASK_STATUS_THEME[safeStatus]) return TASK_STATUS_THEME[safeStatus];
  if (OPPORTUNITY_STATUS_THEME[safeStatus])
    return OPPORTUNITY_STATUS_THEME[safeStatus];

  // Procurement outcomes own their own palette in constants/procurement.js.
  // Re-listing them here as switch cases meant two maps over the same type,
  // free to drift; a badge is also sometimes handed the display label rather
  // than the stored value, so both are looked up.
  if (PROCUREMENT_OUTCOME_THEME[safeStatus])
    return PROCUREMENT_OUTCOME_THEME[safeStatus];
  if (PROCUREMENT_LABEL_THEME[safeStatus])
    return PROCUREMENT_LABEL_THEME[safeStatus];

  if (IPAS_STATUS_THEME[safeStatus]) return IPAS_STATUS_THEME[safeStatus];

  // Legacy / other supports
  switch (safeStatus) {
    case "WON":
      return STATUS_THEME.GREEN;
    case "DRAFT":
    case "REQUESTED":
    case "PENDING":
      return STATUS_THEME.AMBER;
    case "SUBMITTED":
    case "ACTIVE":
    case "ASSIGNED":
      return STATUS_THEME.BLUE;
    case "CANCELLED":
      return STATUS_THEME.RED;
    default:
      return STATUS_THEME.MAUVE;
  }
};

export const getStatusDotColor = (status) => {
  const theme = getStatusTheme(status);
  
  switch(theme) {
    case STATUS_THEME.GREEN: return "bg-green-9 shadow-[0_0_8px_rgba(34,197,94,0.3)]";
    case STATUS_THEME.AMBER: return "bg-amber-9 shadow-[0_0_8px_rgba(245,158,11,0.3)]";
    case STATUS_THEME.BLUE: return "bg-blue-9 shadow-[0_0_8px_rgba(59,130,246,0.3)]";
    case STATUS_THEME.RED: return "bg-red-9 shadow-[0_0_8px_rgba(239,68,68,0.3)]";
    case STATUS_THEME.VIOLET: return "bg-violet-9 shadow-[0_0_8px_rgba(139,92,246,0.3)]";
    case STATUS_THEME.ORANGE: return "bg-orange-9 shadow-[0_0_8px_rgba(249,115,22,0.3)]";
    default: return "bg-mauve-9 shadow-[0_0_8px_rgba(158,158,158,0.3)]";
  }
};

// The dot, the word and the ring of a theme, for a status drawn as a mark beside
// its word instead of a pill (the IPAS chain and section rows). Text uses the
// Radix step that clears 4.5:1 on the card, as StatusBadge does; mauve reads as
// the muted foreground. Literal class names, so Tailwind sees every one.
export const getStatusToneClasses = (theme) => {
  switch (theme) {
    case STATUS_THEME.GREEN: return { dot: "bg-green-9", text: "text-green-12", ring: "border-green-9" };
    case STATUS_THEME.AMBER: return { dot: "bg-amber-9", text: "text-amber-12", ring: "border-amber-9" };
    case STATUS_THEME.BLUE: return { dot: "bg-blue-9", text: "text-blue-11", ring: "border-blue-9" };
    case STATUS_THEME.RED: return { dot: "bg-red-9", text: "text-red-11", ring: "border-red-9" };
    case STATUS_THEME.VIOLET: return { dot: "bg-violet-9", text: "text-violet-11", ring: "border-violet-9" };
    case STATUS_THEME.ORANGE: return { dot: "bg-orange-9", text: "text-orange-12", ring: "border-orange-9" };
    default: return { dot: "bg-mauve-7", text: "text-muted-foreground", ring: "border-mauve-7" };
  }
};

export const getStatusColorAlpha = (theme) => {
  switch(theme) {
    case STATUS_THEME.GREEN: return "bg-green-a7 shadow-green-5";
    case STATUS_THEME.AMBER: return "bg-amber-a7 shadow-amber-5";
    case STATUS_THEME.BLUE: return "bg-blue-a7 shadow-blue-5";
    case STATUS_THEME.RED: return "bg-red-a7 shadow-red-5";
    case STATUS_THEME.VIOLET: return "bg-violet-a7 shadow-violet-5";
    case STATUS_THEME.ORANGE: return "bg-orange-a7 shadow-orange-5";
    default: return "bg-mauve-a7 shadow-mauve-5";
  }
};
