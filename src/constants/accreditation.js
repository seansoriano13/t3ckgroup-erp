import { STATUS_THEME } from "./statusTheme.js";

/**
 * Supplier Accreditation (#1548, spec #1547). The statuses, kinds and groups the database checks;
 * src/test/utils/accreditationFields.test.js keeps the company-detail fields in step with it.
 */
export const ACCREDITATION_BUCKET = "accreditation-papers";
export const ACCREDITATION_MAX_BYTES = 10 * 1024 * 1024;
export const ACCREDITATION_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png"];
export const ACCREDITATION_ACCEPT = ".pdf,.jpg,.jpeg,.png";

/** Throws the sentence to show for a file of the wrong type. */
export const checkAccreditationFile = (file) => {
  if (!ACCREDITATION_MIME_TYPES.includes(file.type)) {
    throw new Error(`${file.name} is not a PDF, JPG or PNG. Save or scan it as one of those, then try again.`);
  }
};
/** Checked after a photo is shrunk, so a large photo that shrinks is accepted. */
export const checkAccreditationSize = (name, bytes) => {
  if (bytes > ACCREDITATION_MAX_BYTES) throw new Error(`${name} is over 10 MB. Send a smaller scan or photo.`);
};

export const ACCREDITATION_VERDICT_LABELS = { ok: "Approved", needs_fix: "Declined" };
export const ACCREDITATION_VERDICT_THEMES = { ok: STATUS_THEME.GREEN, needs_fix: STATUS_THEME.RED };
/** The answers of a staff-only paper with a result (CRIF). */
export const ACCREDITATION_RESULTS = [
  { value: "pass", label: "Pass" },
  { value: "flag", label: "Flag" },
  { value: "not_done", label: "Not done" },
];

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
/**
 * The state word and colour of an application (`{ status, invite }`). A cancelled invite reads
 * Cancelled, whatever status its application was left in.
 */
export const accreditationState = ({ status, invite }) =>
  invite?.cancelled_at
    ? { label: "Cancelled", theme: STATUS_THEME.GREY }
    : { label: ACCREDITATION_STATUS_LABELS[status], theme: ACCREDITATION_STATUS_THEMES[status] };

/** The list's Closed tab; every other status is Open. */
export const ACCREDITATION_CLOSED_STATUSES = ["approved", "rejected", "expired"];

export const ACCREDITATION_GROUPS = [
  { no: 1, label: "Legal & Business Registration", short: "Legal & Business" },
  { no: 2, label: "Tax & Financial Documents", short: "Tax & Financial" },
  { no: 3, label: "Company Profile, Capabilities & Compliance", short: "Company Profile" },
];

/** The groups whose files the viewer may open. An approver who is asked opens every group. */
export const viewerOpenGroups = (access, asked) => (asked ? ACCREDITATION_GROUPS.map((g) => g.no) : (access?.open ?? []));

export const validEmail = (email) => /^[^@\s]+@[^@\s]+$/.test(email.trim());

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

/** Who may approve an accreditation (#1550): a list of Settings > Approvers. It gives no IPAS right. */
export const ACCREDITATION_APPROVERS_LIST = "accreditation_approvers";
export const ACCREDITATION_APPROVERS_LIST_LABEL = "Supplier Accreditation · Approver";
