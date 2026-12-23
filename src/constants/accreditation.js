import { STATUS_THEME } from "./statusTheme.js";

/**
 * Supplier Accreditation (#1548, spec #1547). The statuses, kinds and groups the database checks;
 * src/test/utils/accreditationFields.test.js keeps the company-detail fields in step with it.
 */
export const ACCREDITATION_BUCKET = "accreditation-papers";
export const ACCREDITATION_MAX_BYTES = 10 * 1024 * 1024;
export const ACCREDITATION_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png"];
export const ACCREDITATION_ACCEPT = ".pdf,.jpg,.jpeg,.png";

/** Kinds that can be picked. The database also leaves room for "dealer", not offered yet. */
export const APPLICANT_KINDS = ["supplier", "construction_supplier"];
export const APPLICANT_KIND_LABELS = {
  supplier: "Supplier",
  construction_supplier: "Construction Supplier",
  dealer: "Dealer",
};

export const ACCREDITATION_STATUSES = [
  "draft",
  "submitted",
  "under_review",
  "returned",
  "for_approval",
  "approved",
  "rejected",
  "expired",
];
export const ACCREDITATION_STATUS_LABELS = {
  draft: "Draft",
  submitted: "Submitted",
  under_review: "Under Review",
  returned: "Returned",
  for_approval: "For Approval",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
};
export const ACCREDITATION_STATUS_THEMES = {
  draft: STATUS_THEME.GREY,
  submitted: STATUS_THEME.BLUE,
  under_review: STATUS_THEME.AMBER,
  returned: STATUS_THEME.ORANGE,
  for_approval: STATUS_THEME.VIOLET,
  approved: STATUS_THEME.GREEN,
  rejected: STATUS_THEME.RED,
  expired: STATUS_THEME.RED,
};
/** The list's Closed tab; every other status is Open. */
export const ACCREDITATION_CLOSED_STATUSES = ["approved", "rejected", "expired"];

export const ACCREDITATION_GROUPS = [
  { no: 1, label: "Legal & Business Registration" },
  { no: 2, label: "Tax & Financial Documents" },
  { no: 3, label: "Company Profile, Capabilities & Compliance" },
];

/**
 * The company details the applicant fills in. Mirrors _accreditation_detail_fields() in the database.
 * `bank` fields belong to group 2 and are kept apart.
 */
export const ACCREDITATION_DETAIL_FIELDS = [
  { key: "registered_name", label: "Registered name" },
  { key: "trade_name", label: "Trade name" },
  { key: "address", label: "Address" },
  { key: "tin", label: "TIN" },
  { key: "contact_person", label: "Contact person" },
  { key: "position", label: "Position" },
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" },
  { key: "website", label: "Website" },
  { key: "line_of_business", label: "Line of business" },
  { key: "bank_name", label: "Bank name", bank: true },
  { key: "account_name", label: "Account name", bank: true },
  { key: "account_number", label: "Account number", bank: true },
];

/** The private link. The token is in the fragment, so it reaches no server log or error tracker. */
export const accreditationLink = (token, origin = window.location.origin) => `${origin}/accreditation#${token}`;
