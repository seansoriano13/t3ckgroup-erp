import {
  IPAS_COSTING_SECTION,
  IPAS_FILING_SECTION,
  IPAS_SIGNER_LIST,
  IPAS_SIGNER_LIST_LABELS,
  IPAS_STATUS,
  IPAS_STATUSES,
  IPAS_STATUS_LABELS,
  ipasSectionNo,
} from "./ipas";

/**
 * Order Monitoring (spec #261): the steps an ageing rule can be set on, in the
 * order an order runs. The first ten are the IPAS Status steps before Done (the team's own
 * words, #1156); the rest are the hand-off facts (a delivery with no Transmittal, a Transmittal
 * check still open, section 3 waiting for approval, costs complete and ready to file). The keys
 * are the database's `order_ageing_rules.step` values, so they must match the migration.
 */
export const ORDER_AGEING_STEPS = [
  ...IPAS_STATUSES.filter((step) => step !== IPAS_STATUS.DONE).map((key) => ({ key, label: IPAS_STATUS_LABELS[key] })),
  { key: "no_transmittal", label: "Delivered, no Transmittal raised" },
  { key: "check_open", label: "Transmittal check open" },
  { key: "section_3_approval", label: `Section ${ipasSectionNo(IPAS_COSTING_SECTION)} waiting to be submitted or approved` },
  { key: "ready_to_file", label: "Costs complete, ready to file" },
];

/**
 * Example days shown beside a blank rule as a hint only. Nothing is set from
 * these; a step stays without a rule until Purchasing types a number.
 */
export const ORDER_AGEING_HINTS = {
  customs: 3,
};

/**
 * The four groups the Order Monitoring page shows (#263, spec #261), in the
 * order the page draws them. Filed is collapsed by default.
 */
export const ORDER_GROUP = {
  NEEDS_CHASING: "needs_chasing",
  WAITING_ON_US: "waiting_on_us",
  WAITING_ON_OTHERS: "waiting_on_others",
  FILED: "filed",
};

export const ORDER_GROUPS = [
  ORDER_GROUP.NEEDS_CHASING,
  ORDER_GROUP.WAITING_ON_US,
  ORDER_GROUP.WAITING_ON_OTHERS,
  ORDER_GROUP.FILED,
];

export const ORDER_GROUP_LABELS = {
  [ORDER_GROUP.NEEDS_CHASING]: "Needs chasing",
  [ORDER_GROUP.WAITING_ON_US]: "Waiting on us",
  [ORDER_GROUP.WAITING_ON_OTHERS]: "Waiting on someone else",
  [ORDER_GROUP.FILED]: "Filed",
};

/**
 * Who owes the next thing. Everyone inside the company is "us"; only the
 * supplier, forwarder and port are OTHERS. HELD is an order put On-Hold: it waits
 * for whoever takes it off hold, which may be either.
 */
export const ORDER_OWNER = {
  PURCHASING: "purchasing",
  FINANCE: "finance",
  WAREHOUSE: "warehouse",
  TECHNICAL: "technical",
  ORDER_APPROVERS: "order_approvers",
  GM: "gm",
  CHECK_BY: "check_by",
  SECTION_3_APPROVERS: "section_3_approvers",
  SIGNERS: "signers",
  OTHERS: "others",
  HELD: "held",
};

export const ORDER_OWNER_LABELS = {
  [ORDER_OWNER.PURCHASING]: "Purchasing",
  [ORDER_OWNER.FINANCE]: "Finance",
  [ORDER_OWNER.WAREHOUSE]: "Warehouse",
  [ORDER_OWNER.TECHNICAL]: "Technical",
  [ORDER_OWNER.ORDER_APPROVERS]: "Order approvers",
  [ORDER_OWNER.GM]: "General Manager",
  [ORDER_OWNER.CHECK_BY]: "Check by signers",
  [ORDER_OWNER.SECTION_3_APPROVERS]: IPAS_SIGNER_LIST_LABELS[IPAS_SIGNER_LIST.S6_APPROVED],
  [ORDER_OWNER.SIGNERS]: `Section ${ipasSectionNo(IPAS_FILING_SECTION)} signers`,
  [ORDER_OWNER.OTHERS]: "Supplier, forwarder or port",
  [ORDER_OWNER.HELD]: "Someone to take it off hold",
};
