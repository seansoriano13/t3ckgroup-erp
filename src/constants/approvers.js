import {
  COMMISSION_FINAL_APPROVERS_LIST,
  COMMISSION_FINAL_APPROVERS_LIST_LABEL,
  COMMISSION_MANAGEMENT_LIST,
  COMMISSION_MANAGEMENT_LIST_LABEL,
  IPAS_PAYERS_LIST,
  IPAS_PAYERS_LIST_LABEL,
  IPAS_SIGNER_LIST,
  IPAS_SIGNER_LIST_LABELS,
  REQUEST_APPROVERS_LIST,
  REQUEST_APPROVERS_LIST_LABEL,
  ipasSectionNo,
} from "./ipas";
import { TRANSMITTAL_STAFF_LIST, TRANSMITTAL_STAFF_LIST_LABELS } from "./transmittals";
import { ACCREDITATION_APPROVERS_LIST, ACCREDITATION_APPROVERS_LIST_LABEL } from "./accreditation";
import { COSTING_SIGNER_LIST, COSTING_SIGNER_LIST_LABEL } from "./costing";

/**
 * Settings > Approvers (#1512, spec #1508): every approver list and what being on it lets someone do, and
 * the Approval types they belong to, grouped by module. The lists keep living where they always have
 * (`ipas_signer_lists`, `costing_signer_lists`), so every rule that reads them keeps working; this is only
 * where they are edited. An Approval type that is not named here still appears, under its module, by itself.
 */

export const APPROVER_LIST_LABELS = {
  ...IPAS_SIGNER_LIST_LABELS,
  [IPAS_PAYERS_LIST]: IPAS_PAYERS_LIST_LABEL,
  [REQUEST_APPROVERS_LIST]: REQUEST_APPROVERS_LIST_LABEL,
  [COMMISSION_MANAGEMENT_LIST]: COMMISSION_MANAGEMENT_LIST_LABEL,
  [COMMISSION_FINAL_APPROVERS_LIST]: COMMISSION_FINAL_APPROVERS_LIST_LABEL,
  ...TRANSMITTAL_STAFF_LIST_LABELS,
  ...COSTING_SIGNER_LIST_LABEL,
  [ACCREDITATION_APPROVERS_LIST]: ACCREDITATION_APPROVERS_LIST_LABEL,
};

/** Shown on hover beside each list: who is on it, and what that lets them do. */
export const APPROVER_LIST_WHO = {
  [IPAS_SIGNER_LIST.S1_APPROVED]: `Approves section ${ipasSectionNo(1)}: buying from and paying the supplier. Never the person who submitted it.`,
  [IPAS_SIGNER_LIST.S3_APPROVED]: `Approves section ${ipasSectionNo(3)}: the importation charges and documents. Never the person who submitted it.`,
  [IPAS_SIGNER_LIST.S6_APPROVED]: `Approves section ${ipasSectionNo(6)}: checks the Computation status and Landed Cost. Never the person who submitted it.`,
  [IPAS_SIGNER_LIST.S7_RECEIVED]: "Receives the IPAS first when it is filed.",
  [IPAS_SIGNER_LIST.S7_NOTED]: "Notes the IPAS at filing, after it is received.",
  [IPAS_SIGNER_LIST.S7_CHECKED]: "Checks the IPAS at filing, after it is received.",
  [IPAS_SIGNER_LIST.S7_APPROVED]: `Approves section ${ipasSectionNo(7)}, which files the IPAS.`,
  [IPAS_SIGNER_LIST.LOGISTICS_SIGNED]: `Signs section ${ipasSectionNo(8)}, Logistics, once the goods are at their location. Filing waits for it.`,
  [IPAS_PAYERS_LIST]: "Pays what is asked for on an IPAS. Gets a bell on each new ask and sees the For payment count. Gives no other right.",
  [REQUEST_APPROVERS_LIST]: "Approves every Purchase Request: yes or no for the whole request. Gets a bell on each new request and reads every Purchase Request. Never stops the Buyer, and gives no IPAS right.",
  [COMMISSION_MANAGEMENT_LIST]: "Sees every commission figure, as a Super Admin and Finance access do. Gives no IPAS right.",
  [COMMISSION_FINAL_APPROVERS_LIST]: "Two people who both approve every Commission Release, in any order. Nobody else can, not even a Super Admin. They see every commission figure. Gives no IPAS right.",
  [TRANSMITTAL_STAFF_LIST.WAREHOUSE]: "Signs a Transmittal's Warehouse checking and releasing; may raise one and sign Received in Odoo. Reads Transmittals, not the IPAS.",
  [TRANSMITTAL_STAFF_LIST.TECHNICAL]: "Signs a Transmittal's Technical inspection and is the TCA in-charge. Reads Transmittals, not the IPAS.",
  [TRANSMITTAL_STAFF_LIST.LOGISTICS]: "May raise a Transmittal. Reads Transmittals, not the IPAS.",
  [TRANSMITTAL_STAFF_LIST.CHECK_BY]: "Checks a finished Transmittal (two different people close it) and signs off Canvasses as the purchasing approver. Reads Transmittals, not the IPAS.",
  [COSTING_SIGNER_LIST.FINAL_ACQUIRE]: "Decides the Bid Decision, writes the markup factor, and reads the summary and the margin. A Super Admin is not on it unless added here.",
  [COSTING_SIGNER_LIST.EVALUATION]: "Approves an S0 Evaluation once for the whole matrix. A Super Admin approves only when on this list, and the Technical in-charge never approves their own SOR.",
  [COSTING_SIGNER_LIST.MARKUP]: "Changes the default multiplier and any row's multiplier. Nobody else can; the database refuses them.",
  [ACCREDITATION_APPROVERS_LIST]: "Approves or rejects a Supplier Accreditation whose papers are all checked; approving issues the certificate. Sees that application and its papers, and gives no IPAS right.",
};

/** A list where each person has a place, and what each place is for (on hover). Place 1 is the first entry. */
export const APPROVER_LIST_PLACES = {
  [COMMISSION_FINAL_APPROVERS_LIST]: [
    { label: "Decides first", who: "Decides scores and Negligence Cases. Either person may approve a release first." },
    { label: "Second", who: "Approves every release too, and decides together with the first where two are needed." },
  ],
};

/** Who is at each place of such a list, `[id | null, ...]`: what the setter takes. */
export const idsByPlace = (listKey, members = []) =>
  APPROVER_LIST_PLACES[listKey].map((_, i) => members.find((m) => m.place === i + 1)?.employeeId ?? null);

/** The lists that live in `costing_signer_lists`; every other list lives in `ipas_signer_lists`. */
export const COSTING_APPROVER_LISTS = Object.values(COSTING_SIGNER_LIST);

/** Module groups, in the order the screen shows them. An entry with a `typeKey` shows that type's steps once it is Live. */
export const APPROVER_GROUPS = [
  {
    module: "purchasing",
    title: "Purchasing",
    entries: [
      { key: "request_approval", label: "Purchase Request approval", typeKey: "request_approval", lists: [REQUEST_APPROVERS_LIST] },
      {
        key: "ipas_sections",
        label: "IPAS sections: Order, Payments, Costs",
        lists: [IPAS_SIGNER_LIST.S1_APPROVED, IPAS_SIGNER_LIST.S3_APPROVED, IPAS_SIGNER_LIST.S6_APPROVED],
      },
      { key: "ipas_delivery", label: "IPAS Delivery", lists: [IPAS_SIGNER_LIST.LOGISTICS_SIGNED] },
      {
        key: "ipas_filing",
        label: "IPAS Filing",
        lists: [IPAS_SIGNER_LIST.S7_RECEIVED, IPAS_SIGNER_LIST.S7_NOTED, IPAS_SIGNER_LIST.S7_CHECKED, IPAS_SIGNER_LIST.S7_APPROVED],
      },
      { key: "accreditation", label: "Supplier Accreditation", typeKey: "accreditation", lists: [ACCREDITATION_APPROVERS_LIST] },
      {
        key: "transmittal",
        label: "Transmittal",
        lists: [TRANSMITTAL_STAFF_LIST.WAREHOUSE, TRANSMITTAL_STAFF_LIST.TECHNICAL, TRANSMITTAL_STAFF_LIST.CHECK_BY],
      },
    ],
  },
  {
    module: "costing",
    title: "Costing Matrix",
    entries: [
      { key: "bid_decision", label: "Bid Decision", typeKey: "bid_decision", lists: [COSTING_SIGNER_LIST.FINAL_ACQUIRE] },
      { key: "s0_evaluation", label: "S0 Evaluation approval", lists: [COSTING_SIGNER_LIST.EVALUATION] },
    ],
  },
  {
    module: "commission",
    title: "Commission",
    entries: [
      { key: "commission_releases", label: "Commission Release lines", typeKey: "commission_line", lists: [COMMISSION_MANAGEMENT_LIST] },
      { key: "commission_release", label: "Commission Release, as a whole", typeKey: "commission_release", lists: [COMMISSION_FINAL_APPROVERS_LIST] },
      // The same two people: their list is on the entry above, and only there.
      { key: "negligence_case", label: "Negligence Case, by the same two people", typeKey: "negligence_case", lists: [] },
    ],
  },
];

/** Lists that give someone a job but are not an approval step. */
export const OTHER_APPROVER_LISTS = [IPAS_PAYERS_LIST, TRANSMITTAL_STAFF_LIST.LOGISTICS, COSTING_SIGNER_LIST.MARKUP];

export const MODULE_TITLES = Object.fromEntries(APPROVER_GROUPS.map((g) => [g.module, g.title]));
