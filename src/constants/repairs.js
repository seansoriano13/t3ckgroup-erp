/** The Repair list (#2011): the words the screens share with the database. */

export const REPAIR_STATE = {
  OPEN: "open",
  FIXED: "fixed",
  REPLACED: "replaced",
  RETURNED: "returned",
  WRITTEN_OFF: "written_off",
};

export const REPAIR_STATE_LABELS = {
  [REPAIR_STATE.OPEN]: "Open",
  [REPAIR_STATE.FIXED]: "Fixed",
  [REPAIR_STATE.REPLACED]: "Replaced",
  [REPAIR_STATE.RETURNED]: "Returned to supplier",
  [REPAIR_STATE.WRITTEN_OFF]: "Written off",
};

export const REPAIR_CLOSE_STATES = [REPAIR_STATE.FIXED, REPAIR_STATE.REPLACED, REPAIR_STATE.RETURNED, REPAIR_STATE.WRITTEN_OFF];

/** StatusBadge tone per state. */
export const REPAIR_STATE_TONES = {
  [REPAIR_STATE.OPEN]: "amber",
  [REPAIR_STATE.FIXED]: "green",
  [REPAIR_STATE.REPLACED]: "green",
  [REPAIR_STATE.RETURNED]: "blue",
  [REPAIR_STATE.WRITTEN_OFF]: "mauve",
};

/** The private bucket for photos added on an item. Paths: <item>/<uuid>-<name>. */
export const REPAIR_PHOTOS_BUCKET = "repair-photos";
export const REPAIR_PHOTO_MAX_BYTES = 20971520;

export const repairPath = (id) => `/repairs?item=${encodeURIComponent(id)}`;
