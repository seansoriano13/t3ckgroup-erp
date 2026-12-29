/** The delivery checklist, "Check before leaving" (#2012). */
export const DELIVERY_PHOTOS_BUCKET = "delivery-photos";
export const DELIVERY_PHOTO_MAX_BYTES = 20 * 1024 * 1024;

export const DELIVERY_STATE = { OPEN: "open", ALL_SET: "all_set", MISSING: "missing" };
export const DELIVERY_STATE_LABELS = { open: "Not saved yet", all_set: "All set", missing: "Something is missing" };

export const deliveryPath = (opportunityId) => `/deliveries/${encodeURIComponent(opportunityId)}`;
