import { supabase } from "../lib/supabase";
import { fetchAllRows, fetchAllRowsIn } from "../lib/fetchAllRows";
import { notificationService } from "./notificationService";
import { transmittalService } from "./transmittalService";
import { readIpasStatusFacts, readWorkedOn } from "./ipasStatusFacts";
import {
  IPAS_APPROVAL_LIST,
  IPAS_COMPUTATION_STATUSES,
  IPAS_DOCUMENT_APPLIES_TO,
  IPAS_DOCUMENT_APPLIES_TO_VALUES,
  IPAS_DOCUMENT_USED_FOR,
  IPAS_DOCUMENT_USED_FOR_VALUES,
  IPAS_FILE_RULE_DEFAULTS,
  IPAS_REQUIRED_BEFORE_VALUES,
  IPAS_ERROR,
  IPAS_LANDED_COST_SPLITS,
  IPAS_WITHHOLDINGS,
  IPAS_NOTIFICATION,
  IPAS_OPTION_LIST,
  IPAS_OPTION_LIST_NOUNS,
  IPAS_OVERRIDE_FIELDS,
  IPAS_PAYMENT_KINDS,
  IPAS_LOGISTICS_SECTION,
  IPAS_PRE_FILING_SECTIONS,
  IPAS_PRIORITIES,
  IPAS_PURPOSE,
  IPAS_PURPOSES,
  IPAS_SEND_BACK_SECTIONS,
  IPAS_UNDO_APPROVAL_SECTIONS,
  IPAS_SECTION_7_LIST,
  IPAS_SECTION_7_ROLES,
  ipasSectionLabel,
  ipasSectionNo,
  ipasSectionWord,
  ipasSectionName,
  IPAS_PAYERS_LIST,
  REQUEST_APPROVERS_LIST,
  COMMISSION_FINAL_APPROVERS_LIST,
  COMMISSION_MANAGEMENT_LIST,
  IPAS_SIGNER_LISTS,
  IPAS_FILING_SECTION,
  IPAS_SIGNOFF_ROLE,
  IPAS_SIGNOFF_ROLE_LABELS,
  IPAS_SIGNOFF_SECTIONS,
  IPAS_SIGNOFF_STAGE,
  IPAS_SOURCES,
  IPAS_STATE,
  IPAS_STATE_FILTER_ALL,
  IPAS_TICK_SIDES,
  IPAS_STATUS,
  IPAS_STATUSES,
} from "../constants/ipas";
import { ACCREDITATION_APPROVERS_LIST } from "../constants/accreditation";
import { APPROVER_LIST_PLACES } from "../constants/approvers";
import { PO_NUMBER_HINT, isValidPoNumber, normalizePoNumber } from "../constants/procurement";
import {
  ipasCurrency,
  ipasEntity,
  ipasSupplier,
  salesReferencesIn,
  shapeBankDetails,
  shapeIpas,
} from "../utils/ipas";
import { isIsoDate, parseAmountInput, pesosReplaceRate, shapePayment } from "../utils/ipasPayments";
import { PERCENT_ERROR, parsePercentInput, percentApplies } from "../utils/ipasPaymentPercent";
import { sumPesos } from "../utils/landedCost";
import { shapeDocuments, unfiledRequiredDocuments } from "../utils/ipasDocuments";
import { isLandedCostFinal, shapeSignoff } from "../utils/ipasSignoffs";
import { rawOf } from "../utils/ipasOptimistic";
import { REFUSAL } from "../constants/refusal";
import { ipasAccountCheckService } from "./ipasAccountCheckService";
import { shapeIpasSummaries } from "../utils/ipasSummary";
import { ipasFigures, odooPoTotal } from "../utils/ipasFigures";
import { TRANSMITTAL_OPTION_LIST, TRANSMITTAL_STAFF_LISTS } from "../constants/transmittals";

const IPAS_SELECT =
  "*, creator:employees!ipas_created_by_fkey(id, name, avatar_path, call_sign), canceller:employees!ipas_cancelled_by_fkey(id, name)," +
  " import_clearance_typer:employees!ipas_import_clearance_typed_by_fkey(id, name)," +
  " delivered_typer:employees!ipas_delivered_typed_by_fkey(id, name)," +
  " actual_checker:employees!ipas_actual_checking_by_fkey(id, name)," +
  // The IPAS Status steps reached, each with the day and who set it (ADR 0054).
  " status_steps:ipas_status_steps(step, reached_on, set_at, setter:employees!ipas_status_steps_set_by_fkey(id, name))," +
  // The asks for payment (ADR 0055); the open one (no closed_at) makes the Payment status For payment.
  " payment_asks:ipas_payment_asks(id, amount, purpose, note, priority, percent_of_order, asked_by, asked_at, closed_at, closed_reason, paid_by_payment_id, paid_by_charge_id, charge_kind_id, currency, charge_kind:ipas_options!ipas_payment_asks_charge_kind_id_fkey(id, label), asker:employees!ipas_payment_asks_asked_by_fkey(id, name))";
// The list reads every column but the Odoo copy, and of the copy only the slice it
// shows (`ipas_list_copy`: no line detail, #928). It also reads each IPAS's payments
// (kind, amount, method) so the money columns need no per-record fetch (#596).
// The kinds an IPAS needs and where each stands (#1251). Read on the record only, not on the list.
const COMPLIANCE_SELECT =
  ", compliance_requirements:ipas_compliance_requirements(id, kind_id, done_on, note, done_by, kind:ipas_options!ipas_compliance_requirements_kind_id_fkey(id, label, sort, active), files:ipas_compliance_requirement_files(id, url, file_name, created_at, creator:employees!ipas_compliance_requirement_files_created_by_fkey(id, name)))";
const LIST_COLUMNS = [
  "id", "number", "po_number", "odoo_po_id", "priority", "source", "purpose", "remarks", "odoo_fetched_at",
  "state", "cancel_reason", "cancelled_by", "cancelled_at", "filed_at", "created_by", "created_at", "updated_at",
  "supplier_contact", "pi_number", "entity_override", "source_doc_override", "analytic_override",
  "odoo_change_note", "odoo_changed_since_filing", "pi_qt_amount", "freight_service_id", "landed_cost_split",
  "computation_status", "status", "status_before_payment", "expected_on", "shipped_out_on", "onboard_on", "arrived_in_ph_on", "arrived_in_whs_on",
  "import_clearance_on", "import_clearance_typed_by", "import_clearance_typed_at", "delivered_on",
  "delivered_typed_by", "delivered_typed_at", "actual_checking_by", "actual_checking_at", "item_location_id", "direct_delivery",
  "google_sheet", "gantt_chart", "on_hold", "on_hold_note", "status_remark", "status_remark_at", "sor_warning_checked", "freight_amount",
  "freight_currency", "freight_billed_by_supplier", "freight_attachment_url", "retail_multiplier",
  "wholesale_discount_pct", "withholding",
].join(", ");
const LIST_SELECT =
  LIST_COLUMNS +
  ", odoo_copy:ipas_list_copy" +
  IPAS_SELECT.slice(1) +
  ", ipas_payments(kind, amount, method_id, method_other, paid_on, created_at)";
const EVENT_SELECT = "*, actor:employees!ipas_events_actor_id_fkey(id, name, avatar_path)";
const PAYMENT_SELECT = "*, creator:employees!ipas_payments_created_by_fkey(id, name), ipas_payment_files(id, url, file_name, created_at, creator:employees!ipas_payment_files_created_by_fkey(id, name))";
const CHARGE_SELECT = "*, creator:employees!ipas_charges_created_by_fkey(id, name)";
/** Every list kept in ipas_signer_lists: the sign-off, payer, approver and Transmittal staff lists. */
const SIGNER_LIST_KEYS = [
  ...IPAS_SIGNER_LISTS,
  IPAS_PAYERS_LIST,
  REQUEST_APPROVERS_LIST,
  COMMISSION_FINAL_APPROVERS_LIST,
  COMMISSION_MANAGEMENT_LIST,
  ACCREDITATION_APPROVERS_LIST,
  ...TRANSMITTAL_STAFF_LISTS,
];

const SIGNOFF_SELECT =
  "*, signer:employees!ipas_signoffs_signed_by_fkey(id, name, avatar_path, call_sign)," +
  " clearer:employees!ipas_signoffs_cleared_by_fkey(id, name)";

/**
 * An IPAS error the screen can word: `code` is one of IPAS_ERROR.
 *
 * "Odoo has no such PO" and "Odoo could not be asked" are different codes on
 * purpose. The first is a real answer; the second says nothing about whether
 * the PO exists, and must never read as the first.
 */
export class IpasError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "IpasError";
    this.code = code;
  }
}

/**
 * IPAS (spec #241, issue #242): the one seam the app uses for the IPAS.
 *
 * Reads and lifecycle land here first (#242); the Odoo refresh, overrides and
 * the typed header values follow (#243); payments, charges, the option lists
 * and Landed Cost (#244); bank details and the changed-account flag (#245);
 * documents, Supplier Origin and the buyer track (#246); the sign-offs of
 * sections 1 and 3 and the signer lists behind them (#247); section 7 and
 * Filing, the freeze and reopening (#248). Every IPAS write is an RPC: the
 * database decides who may make it and writes the history row (ADR 0013). The option lists are plain rows under
 * row level security (nobody deletes one).
 *
 * Landed Cost is not stored: `get` reads it from the database (`ipas_landed_cost`,
 * the one copy of the maths, #283), worked from the Odoo copy, the payment and
 * charge rows and the spread and status columns, so a changed PO, payment or
 * charge shows on the next read.
 *
 * The Odoo read is `odoo-po-ipas` (read-only). Creating reads the PO first and
 * stores that copy; the database never talks to Odoo.
 */
export const ipasService = {
  // ── The Odoo PO ──────────────────────────────────────────────────────────

  /**
   * Reads a PO from Odoo as the IPAS's stored copy: `{ po, supplier, lines,
   * receipts, bills }`. Throws an IpasError:
   *   PO_INVALID        not "P" and digits (nothing was asked)
   *   PO_NOT_FOUND      Odoo answered, and has no PO of that exact name
   *   ODOO_UNAVAILABLE  Odoo couldn't be asked (not configured, down, timed out)
   */
  async readPurchaseOrder(poNumber) {
    const po = normalizePoNumber(poNumber);
    if (!isValidPoNumber(po)) throw new IpasError(IPAS_ERROR.PO_INVALID, PO_NUMBER_HINT);

    let answer;
    try {
      const { data, error } = await supabase.functions.invoke("odoo-po-ipas", { body: { poNumber: po } });
      if (error) throw error;
      answer = data;
    } catch {
      throw unavailable(po);
    }

    // `success: false` is the function's "could not check".
    if (!answer?.success) throw unavailable(po);
    if (!answer.found) {
      throw new IpasError(IPAS_ERROR.PO_NOT_FOUND, `Odoo has no purchase order named ${po}.`);
    }
    const { po: header, supplier, lines, receipts, bills } = answer;
    return { po: header, supplier, lines: lines ?? [], receipts: receipts ?? null, bills: bills ?? null };
  },

  /**
   * The SORs whose Sales Reference the copy mentions — in the PO's Source
   * Document or in a line's analytic account name — as
   * `{ id, sor_code, sales_reference, project_title, current_stage_name, found_in }`
   * (found_in: "origin" and/or "analytic"). Only references that name an SOR come back.
   */
  async suggestSors(odooCopy) {
    const mentioned = salesReferencesIn(odooCopy);
    const references = Object.keys(mentioned);
    if (!references.length) return [];

    const { data, error } = await supabase.rpc("ipas_find_sors", { p_refs: references, p_search: null });
    if (error) throw error;
    return (data || []).map((sor) => ({
      ...sorSummaryOf(sor),
      found_in: mentioned[sor.sales_reference] ?? [],
    }));
  },

  /**
   * SORs to attach to a Project IPAS, by SOR number, SO number (Sales
   * Reference) or project, in any case. An SOR with no SO number yet is found
   * too (its `sales_reference` is null).
   */
  async searchSors(term) {
    const search = (term || "").trim();
    if (search.length < 2) return [];
    const { data, error } = await supabase.rpc("ipas_find_sors", { p_refs: null, p_search: search });
    if (error) throw error;
    return (data || []).map(sorSummaryOf);
  },

  /** Up to 5 SORs most recently named on IPAS the caller raised, newest first. */
  async recentSors() {
    const { data, error } = await supabase.rpc("ipas_recent_sors");
    if (error) throw error;
    return (data || []).map(sorSummaryOf);
  },

  /**
   * The live (not cancelled) IPAS already raised for a PO, as `{ id, number,
   * state }`, or null. The database refuses a second one either way; this is
   * so the raise form can say so before asking for the rest.
   */
  async findLive(poNumber) {
    const po = normalizePoNumber(poNumber);
    if (!isValidPoNumber(po)) return null;
    const { data, error } = await supabase
      .from("ipas")
      .select("id, number, state")
      .eq("po_number", po)
      .neq("state", "cancelled")
      .limit(1);
    if (error) throw error;
    return data?.[0] ?? null;
  },

  /** `{ id, number }` of the IPAS with this TGIPAS_ number (any case), or null. */
  async findByNumber(number) {
    const wanted = String(number ?? "").trim();
    if (!wanted) return null;
    const { data, error } = await supabase.from("ipas").select("id, number").ilike("number", wanted).limit(1);
    if (error) throw error;
    return data?.[0] ?? null;
  },

  // ── Raise, list, read ────────────────────────────────────────────────────

  /**
   * Raises an IPAS against an Odoo PO. The server reads the PO from Odoo
   * itself (#550) and refuses when Odoo doesn't have it (PO_NOT_FOUND) or
   * couldn't be asked (ODOO_UNAVAILABLE); an RFQ is accepted. The database refuses a second live
   * IPAS for the PO (23505) and a Project with no SOR (22023). Returns the
   * new row, with its TGIPAS_ number.
   */
  async create({ poNumber, priority, source, purpose, sorIds = [], remarks = "" }) {
    const po = normalizePoNumber(poNumber);
    if (!isValidPoNumber(po)) throw new IpasError(IPAS_ERROR.PO_INVALID, PO_NUMBER_HINT);
    requireOneOf(priority, IPAS_PRIORITIES, "Pick a Priority.");
    requireOneOf(source, IPAS_SOURCES, "Pick a Source.");
    requireOneOf(purpose, IPAS_PURPOSES, "Pick a Purpose.");
    requireSorsFitPurpose(purpose, sorIds);

    // The server asks Odoo itself and stores its own copy (#550); nothing the
    // browser holds about the PO is sent.
    let answer;
    try {
      const { data, error } = await supabase.functions.invoke("odoo-po-ipas", {
        body: { action: "raise", poNumber: po, priority, source, purpose, sorIds, remarks: remarks || null },
      });
      if (error) throw error;
      answer = data;
    } catch {
      throw unavailable(po);
    }

    if (answer?.success && answer.ipas) return answer.ipas;
    if (answer?.hint === "odoo_not_found") {
      throw new IpasError(IPAS_ERROR.PO_NOT_FOUND, `Odoo has no purchase order named ${po}.`);
    }
    if (answer?.hint === "odoo_unavailable" || !answer?.refused) throw unavailable(po);
    // Any other refusal reads as the database's own, with its code.
    throw Object.assign(new Error(String(answer.message ?? "").replace(/^ipas_create:\s*/, "")), { code: answer.code });
  },

  /**
   * The IPAS list: `{ state, entity, purpose }`. `state` is open, filed,
   * cancelled or "all" (the default); `entity` is an Odoo company name (the
   * IPAS's entity); `purpose` is a Purpose. Newest first, each with its SORs
   * and its `payments` (shaped: kind, amount, method label; #596) for the IPAS
   * figures. The database returns only what the caller may read.
   */
  async list({ state = IPAS_STATE_FILTER_ALL, entity = null, purpose = null } = {}) {
    // Read in pages: the server stops a list at 1,000 rows without an error.
    const query = fetchAllRows(() => {
      let page = supabase
        .from("ipas")
        .select(LIST_SELECT)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true });
      if (state && state !== IPAS_STATE_FILTER_ALL) page = page.eq("state", state);
      if (purpose) page = page.eq("purpose", purpose);
      return page;
    }).then(
      (data) => ({ data, error: null }),
      (error) => ({ data: null, error }),
    );

    // Two rounds (#928): the rows and the payment methods side by side, then what is
    // read by the listed ids (their SORs, their sign-off facts, worked on) side by side.
    // Payment methods are option rows read by id, as on the record.
    const [{ data: rows, error }, { data: optionRows, error: optionsError }] = await Promise.all([
      query,
      supabase.from("ipas_options").select("id, list, label"),
    ]);
    if (error) throw error;
    if (optionsError) throw optionsError;
    const options = new Map((optionRows || []).map((option) => [option.id, option]));

    const ids = (rows || []).map((row) => row.id);
    // The SOR headers are asked for by id: the database gives none for a null list. The
    // IPAS Status (#597) and the "Section 3 approved" filter (#586) read the sign-off facts.
    const [sorsByIpas, { section1Started, section3Approved, workedOn }] = await Promise.all([
      readSorHeaders(ids),
      readIpasStatusFacts(ids),
    ]);

    return (rows || [])
      .filter((row) => !entity || ipasEntity(row) === entity)
      .map(({ ipas_payments: paymentRows, ...row }) => ({
        ...shapeIpas(row, sorsByIpas.get(row.id) ?? []),
        payments: (paymentRows || []).map((payment) => shapePayment(payment, options)),
        section3Approved: section3Approved.has(row.id),
        section1Started: section1Started.has(row.id),
        workedOn: workedOn.has(row.id),
      }));
  },

  /**
   * One IPAS with its stored Odoo copy and fetch time, its SORs and its
   * history (oldest first). Null when it doesn't exist or the caller can't
   * read it.
   *
   * Opening an IPAS refreshes the copy first (`refresh`), so what comes back is
   * as current as Odoo allows; when Odoo doesn't answer it is the last copy,
   * and `refresh.ok` is false with the reason. `{ refresh: false }` reads what
   * is stored without asking Odoo (the page does this to paint at once, and
   * refreshes beside it).
   */
  async get(id, { refresh = true } = {}) {
    if (!id) return null;
    const outcome = refresh ? await ipasService.refresh(id) : null;

    const { data: row, error } = await supabase.from("ipas").select(IPAS_SELECT + COMPLIANCE_SELECT).eq("id", id).maybeSingle();
    if (error) throw error;
    if (!row) return null;

    const [sorsByIpas, events, payments, charges, options, fileRules, documents, bank, slips, signoffs, landed, workedOn] = await Promise.all([
      readSorHeaders([id]),
      supabase
        .from("ipas_events")
        .select(EVENT_SELECT)
        .eq("ipas_id", id)
        .order("created_at", { ascending: true }),
      supabase
        .from("ipas_payments")
        .select(PAYMENT_SELECT)
        .eq("ipas_id", id)
        .order("paid_on", { ascending: true })
        .order("created_at", { ascending: true }),
      supabase
        .from("ipas_charges")
        .select(CHARGE_SELECT)
        .eq("ipas_id", id)
        .order("charged_on", { ascending: true })
        .order("created_at", { ascending: true }),
      supabase.from("ipas_options").select("*"),
      supabase.from("ipas_file_rules").select("*").maybeSingle(),
      readDocumentsWithFiles(id),
      readBankDetails(id),
      transmittalService.forIpas(id),
      supabase.from("ipas_signoffs").select(SIGNOFF_SELECT).eq("ipas_id", id).order("signed_at", { ascending: true }),
      supabase.rpc("ipas_landed_cost", { p_ipas_id: id }),
      readWorkedOn([id]),
    ]);
    for (const result of [events, payments, charges, options, fileRules, documents, signoffs, landed]) {
      if (result.error) throw result.error;
    }

    const sors = sorsByIpas.get(id) ?? [];
    const sections = {
      payments: payments.data || [],
      charges: charges.data || [],
      documents: documents.data || [],
      options: options.data || [],
      signoffs: signoffs.data || [],
      slips,
      landedCost: landed.data ?? null,
    };

    return {
      ...shapeIpas(row, sors, sections),
      // The IPAS Status's "changed since raising" fact (#597). Section 1's sign-off state comes from the
      // shaped sign-offs, so an optimistic edit moves the status without a refetch.
      workedOn: workedOn.has(id),
      // The rows it was shaped from, so the page can show an edit before the
      // server has answered (utils/ipasOptimistic.js).
      raw: rawOf({ row, sors, ...sections }),
      // Every option row, inactive ones too: a row that holds a deactivated
      // option still resolves it, and the pickers filter it out for new rows.
      options: options.data || [],
      // The two file switches (#959): proof on every payment, a file on every charge.
      fileRules: fileRules.data ?? null,
      events: events.data || [],
      // Bank details (#245): null when none is typed OR the caller may not read
      // them; canReadBankDetails says which, so the page shows the section only
      // to people the database lets read it.
      bankDetails: bank.bankDetails,
      canReadBankDetails: bank.canRead,
      // The bank account check (#2003): why payment is stopped, if it is.
      accountCheck: bank.accountCheck,
      refresh: outcome,
    };
  },

  /**
   * An IPAS for printing (#250): what `get` returns, caught up with Odoo first
   * unless the IPAS is filed. A filed IPAS prints its frozen copy and never
   * asks Odoo, so printing it can't move "Odoo has changed since filing" or
   * hold the print on Odoo. A cancelled IPAS has no refresh (`refresh` skips
   * it). When Odoo doesn't answer, the last copy prints and `refresh` says so.
   *
   * `refresh` is the outcome, as in `get`: `{ ok, … }`, or for a filed IPAS
   * `{ ok: true, skipped: true, filed: true, fetchedAt }`.
   */
  async getForPrint(id) {
    if (!id) return null;
    const { data: row, error } = await supabase.from("ipas").select("id, state").eq("id", id).maybeSingle();
    if (error) throw error;
    if (!row) return null;

    const filed = row.state === IPAS_STATE.FILED;
    const outcome = filed ? null : await ipasService.refresh(id);
    const ipas = await ipasService.get(id, { refresh: false });
    if (!ipas) return null;

    return {
      ...ipas,
      refresh: filed ? { ok: true, skipped: true, filed: true, changed: false, fetchedAt: ipas.odoo_fetched_at } : outcome,
    };
  },

  // ── The Odoo copy ────────────────────────────────────────────────────────

  /**
   * Refreshes an IPAS's stored copy from Odoo: asks `odoo-po-ipas` (refresh
   * mode), which reads the PO and records it through the server-only
   * `ipas_refresh_from_odoo`, which stores it with its fetch time
   * and a change note, fills a blank contact and P.I #, and, when lines or the
   * total changed, clears the live section 1 and 3 approvals. The preparers of
   * those sections are notified here.
   *
   * Never throws for a refresh that couldn't happen. It answers
   *   { ok: true,  changed, filed, approvalsCleared, fetchedAt }
   *   { ok: true,  skipped: true, fetchedAt }       cancelled IPAS: no refresh
   *   { ok: false, reason, message, fetchedAt }     the last copy stands; reason
   *        is IPAS_ODOO_UNAVAILABLE, IPAS_PO_NOT_FOUND or IPAS_REFRESH_FAILED
   * `fetchedAt` is when the copy now held was fetched. A filed IPAS keeps its
   * frozen copy: only "Odoo has changed since filing" can move.
   */
  async refresh(id) {
    if (!id) return { ok: false, reason: IPAS_ERROR.INVALID, message: "No IPAS.", fetchedAt: null };

    const { data: row, error } = await supabase
      .from("ipas")
      .select("id, po_number, state, odoo_fetched_at")
      .eq("id", id)
      .maybeSingle();
    if (error) return failedRefresh(IPAS_ERROR.REFRESH_FAILED, error.message, null);
    if (!row) return failedRefresh(IPAS_ERROR.INVALID, "That IPAS isn't there.", null);
    if (row.state === IPAS_STATE.CANCELLED) {
      return { ok: true, skipped: true, changed: false, fetchedAt: row.odoo_fetched_at };
    }

    // The server reads the PO from Odoo and records it itself (#550): the browser
    // names the IPAS and never sends a copy to be stored.
    let answer;
    try {
      const { data: reply, error: invokeError } = await supabase.functions.invoke("odoo-po-ipas", {
        body: { action: "refresh", ipasId: id },
      });
      if (invokeError) throw invokeError;
      answer = reply;
    } catch {
      const failure = unavailable(row.po_number);
      return failedRefresh(failure.code, failure.message, row.odoo_fetched_at);
    }

    if (answer?.skipped) return { ok: true, skipped: true, changed: false, fetchedAt: row.odoo_fetched_at };
    if (answer?.found === false) {
      return failedRefresh(
        IPAS_ERROR.PO_NOT_FOUND,
        answer.message || `Odoo has no purchase order named ${row.po_number}.`,
        row.odoo_fetched_at,
      );
    }
    if (answer?.refused) {
      return failedRefresh(
        IPAS_ERROR.REFRESH_FAILED,
        String(answer.message ?? "").replace(/^[a-z_]+:\s*/, ""),
        row.odoo_fetched_at,
      );
    }
    if (!answer?.success || !answer.refreshed) {
      const failure = unavailable(row.po_number);
      return failedRefresh(failure.code, failure.message, row.odoo_fetched_at);
    }
    const data = answer.result;

    const preparerIds = data?.preparer_ids ?? [];
    if (preparerIds.length > 0) {
      const number = data?.ipas?.number ?? "An IPAS";
      await Promise.all(
        preparerIds.map((recipient_id) =>
          notificationService.createNotification({
            recipient_id,
            type: IPAS_NOTIFICATION.PO_CHANGED,
            title: "Odoo PO changed",
            message: `${number} (${row.po_number}): the Odoo PO's lines or total changed, so its approvals were cleared.`,
            reference_id: id,
          }),
        ),
      );
    }

    return {
      ok: true,
      changed: Boolean(data?.changed),
      filed: Boolean(data?.filed),
      approvalsCleared: data?.approvals_cleared ?? [],
      fetchedAt: data?.ipas?.odoo_fetched_at ?? row.odoo_fetched_at,
      // The IPAS row as the refresh left it, so the page can tell whether anything it shows moved (#928).
      row: data?.ipas ?? null,
    };
  },

  /**
   * Overrides Entity (`entity`), Source Doc. (`source_doc`) or Analytic Dist.
   * (`analytic`) on an open IPAS. The override survives every refresh until it
   * is reset, and Odoo's own value stays beside it. Currency, Supplier, item
   * lines and Brand can't be overridden by anyone. Returns the row.
   */
  async overrideField(id, field, value) {
    requireOverridable(field);
    const text = (value || "").trim();
    if (!text) throw new IpasError(IPAS_ERROR.INVALID, "Type a value, or reset the field to Odoo.");
    const { data, error } = await supabase.rpc("ipas_override_field", {
      p_ipas_id: id,
      p_field: field,
      p_value: text,
    });
    if (error) throw error;
    return data;
  },

  /**
   * Save all's safety check (#581): refuses when an event newer than `since` (the newest one the
   * form loaded) exists, meaning someone else saved first. A null `since` skips it.
   */
  async assertUnchanged(id, since) {
    const { error } = await supabase.rpc("ipas_assert_unchanged", { p_ipas_id: id, p_since: since ?? null });
    if (error) throw error;
  },

  /** Resets an overridden field to Odoo's value in one action. Returns the row. */
  async resetOverride(id, field) {
    requireOverridable(field);
    const { data, error } = await supabase.rpc("ipas_reset_override", { p_ipas_id: id, p_field: field });
    if (error) throw error;
    return data;
  },

  /**
   * Types the header values Purchasing owns. Only the keys given are set:
   *   supplierContact, piNumber    text; blank clears (Odoo refills a blank one)
   *   piQtAmount                   the supplier document's amount, in the PO's
   *                                currency; blank clears. Typed, never computed.
   *   freightServiceId             an active freight service, or null to clear
   *   landedCostSplit              value | quantity | equal
   *   computationStatus            encoding | encoded | lc_gs_done | lc_odoo_done | checked
   *   googleSheet, ganttChart      section 2's ticks: true or false (never sign-off gated)
   * Half-typed numbers are refused with a sentence (IpasError INVALID), never a
   * cast error. Returns the row.
   */
  async setHeader(
    id,
    { supplierContact, piNumber, piQtAmount, freightServiceId, landedCostSplit, computationStatus, googleSheet, ganttChart, remarks } = {},
  ) {
    const fields = {};
    if (remarks !== undefined) fields.remarks = remarks ?? "";
    if (supplierContact !== undefined) fields.supplier_contact = supplierContact ?? "";
    if (piNumber !== undefined) fields.pi_number = piNumber ?? "";
    if (piQtAmount !== undefined) {
      const parsed = parseAmountInput(piQtAmount);
      if (!parsed.ok) throw new IpasError(IPAS_ERROR.INVALID, "P.I/QT Amount must be a number.");
      fields.pi_qt_amount = parsed.value;
    }
    if (freightServiceId !== undefined) fields.freight_service_id = freightServiceId || null;
    if (landedCostSplit !== undefined) {
      requireOneOf(landedCostSplit, IPAS_LANDED_COST_SPLITS, "Spread Landed Cost by value, by quantity or equally.");
      fields.landed_cost_split = landedCostSplit;
    }
    if (computationStatus !== undefined) {
      requireOneOf(
        computationStatus,
        IPAS_COMPUTATION_STATUSES,
        "The computation status is Encoding, Encoded, LC GS Done or LC Odoo Done.",
      );
      fields.computation_status = computationStatus;
    }
    if (googleSheet !== undefined) {
      if (typeof googleSheet !== "boolean") throw new IpasError(IPAS_ERROR.INVALID, "Googlesheet is ticked or not.");
      fields.google_sheet = googleSheet;
    }
    if (ganttChart !== undefined) {
      if (typeof ganttChart !== "boolean") throw new IpasError(IPAS_ERROR.INVALID, "Gantt Chart is ticked or not.");
      fields.gantt_chart = ganttChart;
    }
    if (Object.keys(fields).length === 0) {
      throw new IpasError(IPAS_ERROR.INVALID, "Nothing to change.");
    }
    const { data, error } = await supabase.rpc("ipas_set_header", { p_ipas_id: id, p_fields: fields });
    if (error) throw error;
    return data;
  },

  /** The computation status, set by Purchasing. Landed Cost is final from LC Odoo Done. */
  setComputationStatus(id, status) {
    return ipasService.setHeader(id, { computationStatus: status });
  },

  /** How charges, charge fees and shipping fees are spread: value, quantity or equal. */
  setLandedCostSplit(id, split) {
    return ipasService.setHeader(id, { landedCostSplit: split });
  },

  /** The IPAS's one freight service (an active option), or null to clear it. */
  setFreightService(id, optionId) {
    return ipasService.setHeader(id, { freightServiceId: optionId });
  },

  // ── Bank details (#245) ──────────────────────────────────────────────────

  /**
   * Types or changes the supplier's bank details on an open IPAS (Purchasing
   * access only; Finance can read but not type them). Blank clears a value.
   * The database compares the Account # (spaces and dashes stripped) with the
   * same supplier's most recent other IPAS: a difference flags the account,
   * clears the live section 2 approval (stored section 3) and records an event,
   * and the preparers of that section are notified here. The notification names the
   * IPAS and the PO, never an account number.
   *
   * Returns { bankDetails, flagged, accountChanged, approvalsCleared }.
   */
  async setBankDetails(id, { bankName, accountName, accountNumber } = {}) {
    const { data, error } = await supabase.rpc("ipas_set_bank_details", {
      p_ipas_id: id,
      p_bank_name: (bankName || "").trim() || null,
      p_account_name: (accountName || "").trim() || null,
      p_account_number: (accountNumber || "").trim() || null,
    });
    if (error) throw error;

    const preparerIds = data?.preparer_ids ?? [];
    if (preparerIds.length > 0) {
      const { data: ipas } = await supabase.from("ipas").select("number, po_number").eq("id", id).maybeSingle();
      const label = ipas?.number ? `${ipas.number} (${ipas.po_number})` : "An IPAS";
      await Promise.all(
        preparerIds.map((recipient_id) =>
          notificationService.createNotification({
            recipient_id,
            type: IPAS_NOTIFICATION.ACCOUNT_FLAGGED,
            title: "Account # flagged",
            message: `${label}: the supplier's account number differs from their last IPAS, so its ${ipasSectionWord(3)} approval was cleared.`,
            reference_id: id,
          }),
        ),
      );
    }

    return {
      bankDetails: shapeBankDetails(data?.bank_details),
      flagged: Boolean(data?.flagged),
      accountChanged: Boolean(data?.account_changed),
      approvalsCleared: data?.approvals_cleared ?? [],
    };
  },

  // ── Ask for payment (#1188, ADR 0055) ────────────────────────────────────

  /** Purchasing asks for a payment on an open IPAS: amount in the P0's currency, a purpose, an optional note. */
  async askForPayment(id, { amount, purpose, note = null, priority = "high", percent = null, chargeKindId = null, currency = null }) {
    const { data, error } = await supabase.rpc("ipas_ask_for_payment", {
      p_ipas_id: id,
      p_amount: amount,
      p_purpose: purpose,
      p_note: note,
      p_priority: priority,
      p_percent: percent,
      p_charge_kind_id: chargeKindId,
      p_currency: currency,
    });
    if (error) throw error;
    return data;
  },

  /** Changes one open ask (amount, priority, note, % of order), by the ask's own id (#1224). A closed ask is refused. */
  async editPaymentAsk(askId, { amount, priority, note = null, percent = null, currency = null }) {
    const { data, error } = await supabase.rpc("ipas_edit_payment_ask", {
      p_ask_id: askId,
      p_amount: amount,
      p_priority: priority,
      p_note: note,
      p_percent: percent,
      p_currency: currency,
    });
    if (error) throw error;
    return data;
  },

  /** Withdraws one open ask, by the ask's own id (#1224). */
  async withdrawPaymentAsk(askId) {
    const { data, error } = await supabase.rpc("ipas_withdraw_payment_ask", { p_ask_id: askId });
    if (error) throw error;
    return data;
  },

  // ── Payments and charges (#244) ──────────────────────────────────────────

  /**
   * Records a payment on an open IPAS (Purchasing or Finance).
   * `{ kind, paidOn, amount, phpDebited, chargeFeePhp, methodId, checkNo,
   * proofUrl }`: `amount` is in the PO's currency, `phpDebited` is the PHP
   * taken from the bank ("Pesos taken from the bank"); on a foreign-currency
   * PO (pass `isPhpPo: false`) it may be left blank, and Landed Cost is then
   * an estimate until it is filled (#604), and
   * `chargeFeePhp` is always PHP. Returns the payment row.
   */
  async addPayment(id, payment, { isPhpPo = true } = {}) {
    const args = paymentArgs(payment, isPhpPo);
    const { data, error } = await supabase.rpc("ipas_save_payment", { p_ipas_id: id, p_payment_id: null, ...args });
    if (error) throw error;
    return data;
  },

  /** Changes a payment on an open IPAS: the same fields as addPayment, all of them. */
  async updatePayment(paymentId, payment, { isPhpPo = true } = {}) {
    const args = paymentArgs(payment, isPhpPo);
    const { data, error } = await supabase.rpc("ipas_save_payment", { p_ipas_id: null, p_payment_id: paymentId, ...args });
    if (error) throw error;
    return data;
  },

  /** Removes a payment from an open IPAS; the history keeps what was removed. */
  async removePayment(paymentId) {
    const { data, error } = await supabase.rpc("ipas_remove_payment", { p_payment_id: paymentId });
    if (error) throw error;
    return data;
  },

  /** Records a charge on an open IPAS: `{ kindId, chargedOn, amountPhp }`, PHP. Returns the row. */
  async addCharge(id, charge) {
    const args = chargeArgs(charge);
    // A charge saved as paying an open Charge ask closes it (#1227).
    const { data, error } = await supabase.rpc("ipas_add_charge", { p_ipas_id: id, ...args, p_ask_id: charge?.askId || null });
    if (error) throw error;
    const filed = await this._keepChargeFile(data, charge);
    const kept = await this._keepChargeCurrency(filed, charge);
    return filed.fileNotSaved ? { ...kept, fileNotSaved: true } : kept;
  },

  /**
   * `ipas_add_charge` takes no file, so a new charge's file is stored right after it, with nothing else changed. If
   * that second step fails the charge is already saved: it comes back with `fileNotSaved` instead of an error, so
   * nobody saves the same charge twice.
   */
  async _keepChargeFile(row, charge) {
    const url = typeof charge?.attachmentUrl === "string" ? charge.attachmentUrl.trim() : "";
    if (!url) return row;
    const { data, error } = await supabase.rpc("ipas_fill_charge", {
      p_charge_id: row.id,
      p_charged_on: row.charged_on,
      p_amount_php: row.amount_php,
      p_attachment_url: url,
    });
    return error ? { ...row, fileNotSaved: true } : data;
  },

  /**
   * A charge typed in another currency keeps it beside the pesos: `{ currency, amountForeign, rate }`.
   * The pesos were saved by the call before; this stores the currency, the amount in it and the rate.
   * A charge back in pesos clears them. Nothing is called for a charge that was always in pesos.
   */
  async _keepChargeCurrency(row, charge) {
    const code = String(charge?.currency ?? "PHP").trim().toUpperCase();
    if (code === "PHP" && !row?.currency) return row;
    const { data, error } = await supabase.rpc("ipas_set_charge_currency", {
      p_charge_id: row.id,
      p_currency: code,
      p_amount: code === "PHP" ? null : parseAmountInput(charge.amountForeign).value,
      p_rate: code === "PHP" ? null : parseAmountInput(charge.rate).value,
    });
    if (error) throw error;
    return data;
  },

  async updateCharge(chargeId, charge) {
    const args = chargeArgs(charge);
    const { data, error } = await supabase.rpc("ipas_update_charge", { p_charge_id: chargeId, ...args });
    if (error) throw error;
    return data;
  },

  /**
   * Fills (or blanks) a charge: `{ chargedOn, amountPhp, attachmentUrl }` (#709). A blank amount means
   * unknown and blocks section 3; a charge with an amount needs its file before section 3.
   */
  async fillCharge(chargeId, charge) {
    const { chargedOn, amountPhp, attachmentUrl } = charge || {};
    const hasAmount = !(amountPhp === undefined || amountPhp === null || String(amountPhp).trim() === "");
    const read = hasAmount ? parseAmountInput(amountPhp) : { ok: true, value: null };
    if (!read.ok || (read.value !== null && read.value <= 0)) {
      throw new IpasError(IPAS_ERROR.INVALID, "The amount must be a number more than zero, or left blank.");
    }
    if (chargedOn && !isIsoDate(chargedOn)) throw new IpasError(IPAS_ERROR.INVALID, "Give the date of the charge.");
    const { data, error } = await supabase.rpc("ipas_fill_charge", {
      p_charge_id: chargeId,
      p_charged_on: chargedOn || null,
      p_amount_php: read.value,
      p_attachment_url: attachmentUrl || null,
    });
    if (error) throw error;
    return this._keepChargeCurrency(data, charge);
  },

  /**
   * The IPAS's freight (#709): `{ amount, currency, billedBySupplier, attachmentUrl }`. Freight the
   * supplier billed is inside the payments already, so Landed Cost does not add it again.
   */
  async setFreight(id, freight) {
    const { amount, currency, billedBySupplier, attachmentUrl } = freight || {};
    const hasAmount = !(amount === undefined || amount === null || String(amount).trim() === "");
    const read = hasAmount ? parseAmountInput(amount) : { ok: true, value: null };
    if (!read.ok || (read.value !== null && read.value < 0)) {
      throw new IpasError(IPAS_ERROR.INVALID, "The freight must be a number, or left blank.");
    }
    const { data, error } = await supabase.rpc("ipas_set_freight", {
      p_ipas_id: id,
      p_amount: read.value,
      p_currency: currency || null,
      p_billed_by_supplier: Boolean(billedBySupplier),
      p_attachment_url: attachmentUrl || null,
    });
    if (error) throw error;
    return data;
  },

  /** Withholding (2307) on a Local IPAS: "1", "2", "not_applicable", or blank to clear. An Import IPAS is refused by the database. */
  async setWithholding(id, withholding) {
    const value = withholding === undefined || withholding === null || withholding === "" ? null : withholding;
    if (value !== null) requireOneOf(value, IPAS_WITHHOLDINGS, "Withholding is 1%, 2% or Not applicable.");
    const { data, error } = await supabase.rpc("ipas_set_withholding", { p_ipas_id: id, p_withholding: value });
    if (error) throw error;
    return data;
  },

  /** Whether the caller is on the Markup list (or a Super Admin): the only ones who set the multiplier and discount (#710). */
  async canSetMarkup() {
    const { data, error } = await supabase.rpc("ipas_can_set_markup");
    if (error) throw error;
    return Boolean(data);
  },

  /** The retail multiplier and the wholesale discount percent of an IPAS (#710). Markup list only. */
  async setMarkup(id, { multiplier, discount }) {
    const mult = multiplier === null || multiplier === undefined || multiplier === "" ? null : Number(multiplier);
    const disc = Number(discount);
    if ((mult !== null && !(mult > 0)) || !Number.isFinite(disc) || disc < 0 || disc >= 100) {
      throw new IpasError(IPAS_ERROR.INVALID, "The multiplier must be more than zero, and the discount from 0 up to 100.");
    }
    const { data, error } = await supabase.rpc("ipas_set_markup", { p_ipas_id: id, p_multiplier: mult, p_discount_pct: disc });
    if (error) throw error;
    return data;
  },

  async removeCharge(chargeId) {
    const { data, error } = await supabase.rpc("ipas_remove_charge", { p_charge_id: chargeId });
    if (error) throw error;
    return data;
  },

  // ── Documents (#246) ─────────────────────────────────────────────────────

  /**
   * Adds a row for every active document kind matching the IPAS's Source that it
   * doesn't have yet (Purchasing). A new IPAS already got these when it was
   * raised; this catches kinds added to the list since. Rows already there are
   * left as they are. Returns the labels added.
   */
  async suggestDocuments(id) {
    const { data, error } = await supabase.rpc("ipas_suggest_documents", { p_ipas_id: id });
    if (error) throw error;
    return data?.added ?? [];
  },

  /**
   * Adds a document to an open IPAS (Purchasing): a document kind (`kindId`) or
   * a hand-added one with its own name (`label`), never both. `attachmentUrl`
   * is the uploaded file's link, optional. A kind or a name appears once per
   * IPAS. Returns the row.
   */
  async addDocument(id, { kindId = null, label = "", attachmentUrl = "" } = {}) {
    const name = (label || "").trim();
    if (kindId && name) throw new IpasError(IPAS_ERROR.INVALID, "Pick a document kind or type a name, not both.");
    if (!kindId && !name) throw new IpasError(IPAS_ERROR.INVALID, "Pick a document kind or type the document's name.");
    const { data, error } = await supabase.rpc("ipas_add_document", {
      p_ipas_id: id,
      p_kind_id: kindId || null,
      p_label: name || null,
      p_attachment_url: (attachmentUrl || "").trim() || null,
    });
    if (error) throw error;
    return data;
  },

  /**
   * Adds one file to a document (Purchasing): `{ url, fileName }`. The link comes from the upload and must
   * be to the app's own file store. A document holds any number of files (#1153). Returns the file row.
   */
  async addDocumentFile(documentId, { url = "", fileName = "" } = {}) {
    const { data, error } = await supabase.rpc("ipas_add_document_file", {
      p_document_id: documentId,
      p_url: (url || "").trim(),
      p_file_name: (fileName || "").trim() || null,
    });
    if (error) throw error;
    return data;
  },

  /** Removes one file of a document (Purchasing); the document's other files stay. Returns the removed row. */
  async removeDocumentFile(fileId) {
    const { data, error } = await supabase.rpc("ipas_remove_document_file", { p_file_id: fileId });
    // Removing a file that is already gone is the outcome we wanted (a Retry after a partly done save).
    if (error && /ipas_remove_document_file: file .* not found/.test(error.message ?? "")) return null;
    if (error) throw error;
    return data;
  },

  /**
   * Ticks (or, with `value: false`, unticks) one side of a document. `side` is
   * "purchasing" (Purchasing has it: Purchasing access) or "finance" (Finance
   * has it: Finance access). Neither flag ticks for the other; the database
   * refuses it (42501), and the tick is kept in history with who made it.
   * Returns the row.
   */
  async tickDocument(documentId, side, value = true) {
    requireOneOf(side, IPAS_TICK_SIDES, "Tick Purchasing has it or Finance has it.");
    const { data, error } = await supabase.rpc("ipas_tick_document", {
      p_document_id: documentId,
      p_side: side,
      p_value: Boolean(value),
    });
    if (error) throw error;
    return data;
  },

  /**
   * Removes a document row that was added by hand (Purchasing), unless Finance
   * has ticked it. A row with a document kind (suggested, or picked from the
   * list) can't be removed: the database refuses it. History keeps what was
   * removed.
   */
  async removeDocument(documentId) {
    const { data, error } = await supabase.rpc("ipas_remove_document", { p_document_id: documentId });
    if (error) throw error;
    return data;
  },

  // ── The IPAS Status, set by hand (#1154, ADR 0054) ─────────────────────

  /**
   * Sets the IPAS Status to `step` (Purchasing access, Logistics access or a Super Admin): any step
   * forward or back, skipped steps stay blank, going back clears the steps after it. `on` is the day
   * it was reached (`YYYY-MM-DD`), today when left out. Done comes from filing and is refused. Returns the row.
   */
  async setStatus(id, step, on = null) {
    requireOneOf(step, IPAS_STATUSES.filter((s) => s !== IPAS_STATUS.DONE), "Pick a status step.");
    const text = (on ?? "").trim();
    if (text !== "" && !isIsoDate(text)) throw new IpasError(IPAS_ERROR.INVALID, "Give a date.");
    const { data, error } = await supabase.rpc("ipas_set_status", {
      p_ipas_id: id,
      p_step: step,
      p_reached_on: text === "" ? null : text,
    });
    if (error) throw error;
    return data;
  },

  /** Sets the short remark beside the IPAS Status; blank clears it. Same writers as the Status. Returns the row. */
  async setStatusRemark(id, remark) {
    const text = (remark ?? "").trim();
    if (text.length > 500) throw new IpasError(IPAS_ERROR.INVALID, "Keep the remark under 500 characters.");
    const { data, error } = await supabase.rpc("ipas_set_status_remark", { p_ipas_id: id, p_remark: text === "" ? null : text });
    if (error) throw error;
    return data;
  },

  /** Changes the day of a status step already reached, under the same date rules. Returns the row. */
  async setStatusDate(id, step, on) {
    requireOneOf(step, IPAS_STATUSES.filter((s) => s !== IPAS_STATUS.DONE), "Pick a status step.");
    const text = (on ?? "").trim();
    if (!isIsoDate(text)) throw new IpasError(IPAS_ERROR.INVALID, "Give a date.");
    const { data, error } = await supabase.rpc("ipas_set_status_date", { p_ipas_id: id, p_step: step, p_on: text });
    if (error) throw error;
    return data;
  },

  /**
   * Stamps Actual Checking (Purchasing), or clears the stamp with
   * `{ stamped: false }`. The stamp is who and when, and is kept in history.
   * Stamping twice changes nothing. Returns the row.
   */
  async stampActualChecking(id, { stamped = true } = {}) {
    const { data, error } = await supabase.rpc("ipas_stamp_actual_checking", {
      p_ipas_id: id,
      p_stamped: Boolean(stamped),
    });
    if (error) throw error;
    return data;
  },

  // ── The IPAS number series (#600) ────────────────────────────────────────

  /**
   * The number the next IPAS will take: `{ next_value, number_format, highest_given }`,
   * e.g. `number_format` "TGIPAS_049". Any signed-in employee may read it.
   */
  async nextNumber() {
    const { data, error } = await supabase.rpc("ipas_next_number");
    if (error) throw error;
    return data;
  },

  /**
   * Super Admins only: sets the number the next IPAS takes. The database refuses
   * a value at or below the highest number already given (cancelled IPAS
   * included) and records who set it. Returns the same shape as `nextNumber`.
   */
  async setNextNumber(n) {
    const text = String(n ?? "").trim();
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1) {
      throw new IpasError(IPAS_ERROR.INVALID, "The next number is a whole number from 1.");
    }
    const { data, error } = await supabase.rpc("ipas_set_next_number", { p_number: value });
    if (error) throw error;
    return data;
  },

  /** The typed Item Location (an active `item_location` option), or null to clear it. Returns the row. */
  async setItemLocation(id, optionId) {
    const { data, error } = await supabase.rpc("ipas_set_item_location", {
      p_ipas_id: id,
      p_option_id: optionId || null,
    });
    if (error) throw error;
    return data;
  },

  // -- Compliance Requirements (#1251, spec #1247) ------------------------

  /** The active Compliance Requirement kinds, in list order: what the Yes picker offers. */
  async complianceKinds() {
    return ipasService.listOptions(IPAS_OPTION_LIST.COMPLIANCE_KIND, { includeInactive: false });
  },

  /**
   * What an unanswered, open IPAS starts with, from the S0 Evaluation (#1591, spec #1579): the Components named by the
   * Requested Items bought on its PO. `{ state: "kinds", kinds: [{ kindId, label, active }] }`, `{ state: "none", kinds: [] }`
   * or `null` (ask as usual). Writes nothing; a person saves the answer through `setCompliance`.
   */
  async complianceFromS0(id) {
    const { data, error } = await supabase.rpc("ipas_compliance_from_s0", { p_ipas_id: id });
    if (error) throw error;
    if (!data || (data.state !== "kinds" && data.state !== "none")) return null;
    return {
      state: data.state,
      kinds: (data.kinds ?? []).map((kind) => ({ kindId: kind.kind_id, label: kind.label, active: kind.active !== false })),
    };
  },

  /**
   * Answers "Does this order need a Compliance Requirement?" (Purchasing access, Logistics access or a
   * Super Admin, until Filing). `needed` true needs at least one kind id; false removes the kinds. A kind
   * left out of `kindIds` is removed. Returns the IPAS row.
   */
  async setCompliance(id, needed, kindIds = []) {
    if (typeof needed !== "boolean") throw new IpasError(IPAS_ERROR.INVALID, "Answer Yes or No.");
    const kinds = needed ? [...new Set((kindIds ?? []).filter(Boolean))] : [];
    if (needed && kinds.length === 0) throw new IpasError(IPAS_ERROR.INVALID, "Pick at least one kind.");
    const { data, error } = await supabase.rpc("ipas_set_compliance", { p_ipas_id: id, p_needed: needed, p_kind_ids: kinds });
    if (error) throw error;
    return data;
  },

  /** Ticks a kind done: the day (`YYYY-MM-DD`, today when left out) and an optional note. Returns the requirement row. */
  async tickCompliance(requirementId, doneOn = null, note = "") {
    const day = (doneOn ?? "").trim();
    if (day !== "" && !isIsoDate(day)) throw new IpasError(IPAS_ERROR.INVALID, "Give a date.");
    const text = (note ?? "").trim();
    if (text.length > 500) throw new IpasError(IPAS_ERROR.INVALID, "The note is up to 500 characters.");
    const { data, error } = await supabase.rpc("ipas_tick_compliance", {
      p_requirement_id: requirementId,
      p_done_on: day === "" ? null : day,
      p_note: text === "" ? null : text,
    });
    if (error) throw error;
    return data;
  },

  /** Takes a ticked kind back to open. Returns the requirement row. */
  async untickCompliance(requirementId) {
    const { data, error } = await supabase.rpc("ipas_untick_compliance", { p_requirement_id: requirementId });
    if (error) throw error;
    return data;
  },

  /**
   * Adds one file to a Compliance Requirement kind (#1287): `{ url, fileName }`, the link from the upload.
   * Marking done is separate; a kind holds any number of files. Returns the file row.
   */
  async addComplianceFile(requirementId, { url = "", fileName = "" } = {}) {
    const { data, error } = await supabase.rpc("ipas_add_compliance_file", {
      p_requirement_id: requirementId,
      p_url: (url || "").trim(),
      p_file_name: (fileName || "").trim() || null,
    });
    if (error) throw error;
    return data;
  },

  /** Removes one file of a Compliance Requirement kind; its other files stay. Returns the removed row. */
  async removeComplianceFile(fileId) {
    const { data, error } = await supabase.rpc("ipas_remove_compliance_file", { p_file_id: fileId });
    if (error) throw error;
    return data;
  },

  /** Switches Direct delivery to the client on an open IPAS (#1158). Returns the row. */
  async setDirectDelivery(id, on) {
    const { data, error } = await supabase.rpc("ipas_set_direct_delivery", { p_ipas_id: id, p_on: on === true });
    if (error) throw error;
    return data;
  },

  // ── Option lists (#244) ──────────────────────────────────────────────────

  /**
   * The rows of the option lists, in display order: every list, or just one.
   * Inactive ones are included by default (the settings screen shows them and a
   * row that holds one still resolves it); pass `includeInactive: false` for
   * the choices a new row may pick.
   */
  async listOptions(list = null, { includeInactive = true } = {}) {
    let query = supabase.from("ipas_options").select("*");
    if (list) query = query.eq("list", list);
    if (!includeInactive) query = query.eq("active", true);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).sort(
      (a, b) =>
        String(a.list).localeCompare(String(b.list)) ||
        (a.sort ?? 0) - (b.sort ?? 0) ||
        String(a.label).localeCompare(String(b.label)),
    );
  },

  /**
   * Adds an option to the end of a list, or renames one (`id`). Writable by
   * Purchasing access and Super Admins only (row level security). A label is
   * unique within its list, ignoring case.
   */
  async saveOption({ id = null, list, label, appliesTo, usedFor, requiredBefore }) {
    requireOneOf(list, [...Object.values(IPAS_OPTION_LIST), ...Object.values(TRANSMITTAL_OPTION_LIST)], "Pick a list.");
    const name = (label || "").trim();
    if (!name) {
      throw new IpasError(IPAS_ERROR.INVALID, `Type the ${IPAS_OPTION_LIST_NOUNS[list] ?? "option"}'s name.`);
    }

    // A document kind is always marked: which Source it is suggested for, and
    // whether it is documentation, filing or both. Other lists carry neither.
    const marks = {};
    if (list === IPAS_OPTION_LIST.DOCUMENT_KIND) {
      if (appliesTo !== undefined) {
        requireOneOf(appliesTo, IPAS_DOCUMENT_APPLIES_TO_VALUES, "Pick Import, Local or both for the document kind.");
        marks.applies_to = appliesTo;
      }
      if (usedFor !== undefined) {
        requireOneOf(usedFor, IPAS_DOCUMENT_USED_FOR_VALUES, "Pick documentation, filing or both for the document kind.");
        marks.used_for = usedFor;
      }
      // "Required before" (#959): null = not required. Super Admins only (the database refuses others).
      if (requiredBefore !== undefined) {
        if (requiredBefore !== null) requireOneOf(requiredBefore, IPAS_REQUIRED_BEFORE_VALUES, "Pick 1 Order, 3 Costs, 6 Sign-offs or not required.");
        marks.required_before = requiredBefore;
      }
    }

    const current = await ipasService.listOptions(list);
    const clash = current.find((o) => o.id !== id && String(o.label).trim().toLowerCase() === name.toLowerCase());
    if (clash) throw new IpasError(IPAS_ERROR.INVALID, `"${clash.label}" is already on the list.`);

    if (id) {
      const { data, error } = await supabase
        .from("ipas_options")
        .update({ label: name, ...marks })
        .eq("id", id)
        .select()
        .single();
      // An option a filed IPAS uses keeps its name and marks: the database
      // refuses (22023, "ipas_options: ...") for everyone. Say so in a sentence the page can show.
      if (error?.code === REFUSAL.INVALID && /^ipas_options:/.test(error.message ?? "")) {
        throw new IpasError(
          IPAS_ERROR.OPTION_ON_FILED,
          `"${name}" is used on a filed IPAS and can't be changed. Deactivate it and add a new one instead.`,
        );
      }
      if (error) throw error;
      return data;
    }

    const sort = current.reduce((max, o) => Math.max(max, o.sort ?? 0), 0) + 10;
    const { data, error } = await supabase
      .from("ipas_options")
      .insert({
        list,
        label: name,
        sort,
        active: true,
        ...(list === IPAS_OPTION_LIST.DOCUMENT_KIND
          ? {
              applies_to: marks.applies_to ?? IPAS_DOCUMENT_APPLIES_TO.BOTH,
              used_for: marks.used_for ?? IPAS_DOCUMENT_USED_FOR.DOCUMENTATION,
              ...(marks.required_before != null ? { required_before: marks.required_before } : {}),
            }
          : {}),
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  /** The two file switches (#959). Both on when the row is not there (the seeded value). */
  async getFileRules() {
    const { data, error } = await supabase.from("ipas_file_rules").select("*").maybeSingle();
    if (error) throw error;
    return { ...IPAS_FILE_RULE_DEFAULTS, ...(data ?? {}) };
  },

  /** Sets one or both file switches (#959). Super Admins only: the database refuses others. */
  async setFileRules({ proofOnEveryPayment, fileOnEveryCharge }) {
    const changes = {};
    if (proofOnEveryPayment !== undefined) changes.proof_on_every_payment = Boolean(proofOnEveryPayment);
    if (fileOnEveryCharge !== undefined) changes.file_on_every_charge = Boolean(fileOnEveryCharge);
    const { data, error } = await supabase.from("ipas_file_rules").update(changes).eq("id", true).select().single();
    if (error) throw error;
    return data;
  },

  /**
   * The ids of the options a filed IPAS uses. Those can be deactivated and
   * reordered but not renamed (nor re-marked); the database enforces it. Empty
   * when the answer can't be had: the database still refuses, with a sentence.
   */
  async listFiledOptionIds() {
    const { data, error } = await supabase.rpc("ipas_filed_option_ids");
    if (error) return [];
    return Array.isArray(data) ? data : [];
  },

  /**
   * Deactivates (or reactivates) an option. Options are never deleted: a
   * deactivated one is no longer offered for new rows and stays on the rows
   * that already use it.
   */
  async setOptionActive(id, active) {
    const { data, error } = await supabase
      .from("ipas_options")
      .update({ active: Boolean(active) })
      .eq("id", id)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  deactivateOption(id) {
    return ipasService.setOptionActive(id, false);
  },

  /** Puts a list's options in the given order (ids, first to last); the rest follow. */
  async reorderOptions(list, orderedIds) {
    const current = await ipasService.listOptions(list);
    const known = new Set(current.map((o) => o.id));
    const ids = (orderedIds || []).filter((optionId) => known.has(optionId));
    const rest = current.map((o) => o.id).filter((optionId) => !ids.includes(optionId));
    const order = [...ids, ...rest];
    const byId = new Map(current.map((o) => [o.id, o]));

    const writes = [];
    order.forEach((optionId, index) => {
      const sort = (index + 1) * 10;
      if (byId.get(optionId).sort !== sort) {
        writes.push(supabase.from("ipas_options").update({ sort }).eq("id", optionId));
      }
    });
    const results = await Promise.all(writes);
    const failed = results.find((r) => r.error);
    if (failed) throw failed.error;
    return order;
  },

  // ── Sign-offs (#247) ─────────────────────────────────────────────────────

  /**
   * Gives a sign-off on an open IPAS. Sections 1 and 3: `role` is "prepared"
   * (Purchasing access) or "approved" (the section's list, someone other than
   * the preparer, after Prepared). Section 7 (#248): "received", then "noted"
   * and "checked" in either order, then "approved", which files the IPAS; each
   * is its own list's, and section 7 opens once sections 1, 2 and 3 (stored 1, 3 and 6) are approved.
   * The database decides and refuses with its own sentence (42501 not yours to
   * give, 55000 wrong state, Approved before LC Odoo Done included).
   * `declineSignature` signs without the stored signature, so the printed form
   * shows the name only.
   *
   * Before section 7's Approved files, the Odoo copy is refreshed (a copy Odoo
   * can't be asked for stands), so the filed copy is current whichever screen
   * signs; if that clears approvals, nothing is filed and it says so.
   *
   * Filing only warns about documents. Before section 7's Approved files, this
   * works out the required documents nobody has ticked (`filingWarnings`); when
   * there are any it signs nothing and answers
   *   { signoff: null, notified: 0, filed: false, warnings: [...], needsConfirm: true }
   * and files only when called again with `{ confirm: true }`. Nothing is
   * checked for a call that couldn't file anyway (costs not complete, a step
   * not given): the database's refusal is the answer there.
   *
   * Each step tells exactly the next list, never the signer:
   *   Prepared                        that section's approval list
   *   sections 1, 2 and 3 all approved  the Received list (whichever approval came last)
   *   Received                        the Noted and Checked lists
   *   Noted and Checked both given    the section 7 Approved list
   *
   * Returns { signoff, notified, filed, warnings } — the shaped sign-off, how
   * many people were told, whether this filed the IPAS.
   */
  async sign(id, section, role, { declineSignature = false, confirm = false } = {}) {
    requireSignoffSection(section);
    // Filing's Checked is the one merged Check (#1173); every caller gets it through here.
    if (section === IPAS_FILING_SECTION && role === IPAS_SIGNOFF_ROLE.CHECKED) {
      const { notified } = await ipasService.signCheck(id, { declineSignature });
      return { signoff: null, notified, filed: false, warnings: [] };
    }
    if (section === 7) {
      requireOneOf(
        role,
        IPAS_SECTION_7_ROLES,
        `Section ${ipasSectionNo(7)} is Received, then Noted and Checked, then Approved.`,
      );
    } else {
      requireOneOf(
        role,
        [IPAS_SIGNOFF_ROLE.PREPARED, IPAS_SIGNOFF_ROLE.APPROVED],
        "A section is Prepared, then Approved.",
      );
    }

    if (section === 7 && role === IPAS_SIGNOFF_ROLE.APPROVED) {
      // Filing freezes the Odoo copy, so file a current one, whichever screen the
      // person signs from. Odoo being down is no reason to stop: the stored copy
      // stands (`refresh` never throws for that).
      const refreshed = await ipasService.refresh(id);
      if (refreshed.ok && (refreshed.approvalsCleared?.length ?? 0) > 0) {
        throw new IpasError(
          IPAS_ERROR.INVALID,
          "The Odoo PO changed since it was last read, so its approvals were cleared and nothing was filed. Get the sections approved again, then file.",
        );
      }
    }

    if (section === 7 && role === IPAS_SIGNOFF_ROLE.APPROVED && !confirm) {
      const { ready, warnings } = await readFilingState(id);
      if (ready && warnings.length > 0) {
        return { signoff: null, notified: 0, filed: false, warnings, needsConfirm: true };
      }
    }

    const { data, error } = await supabase.rpc("ipas_sign", {
      p_ipas_id: id,
      p_section: section,
      p_role: role,
      p_decline_signature: Boolean(declineSignature),
    });
    if (error) throw error;

    const recipients = data?.notify_ids ?? [];
    if (recipients.length > 0) {
      const stage = data?.stage ?? IPAS_SIGNOFF_STAGE.SECTION_PREPARED;
      const label = await readIpasLabel(id, data?.ipas);
      const note = stageNotification(stage, { label, section, role });
      await Promise.all(
        recipients.map((recipient_id) =>
          notificationService.createNotification({
            recipient_id,
            sender_id: data?.signoff?.signed_by ?? null,
            type: note.type,
            title: note.title,
            message: note.message,
            reference_id: id,
          }),
        ),
      );
    }

    return {
      signoff: data?.signoff ? shapeSignoff(data.signoff) : null,
      notified: recipients.length,
      filed: Boolean(data?.filed),
      warnings: [],
    };
  },

  /**
   * Gives several sign-offs of sections 1, 2 and 3 (stored 1, 3 and 6) in one go:
   * "Send for signing" prepares them all, "Approve" approves every one the
   * person may. `steps` is [{ section, role }]. Each is still its own database
   * sign-off (the database checks each), but the people to tell are told once.
   * Stops at the first refusal; the ones given before it stay.
   * Returns { given, notified }.
   */
  async signMany(id, steps, { declineSignature = false } = {}) {
    const recipients = new Map();
    let last = null;
    let given = 0;
    for (const { section, role } of steps) {
      requireSignoffSection(section);
      const { data, error } = await supabase.rpc("ipas_sign", {
        p_ipas_id: id,
        p_section: section,
        p_role: role,
        p_decline_signature: Boolean(declineSignature),
      });
      if (error) throw error;
      given += 1;
      for (const recipient of data?.notify_ids ?? []) recipients.set(recipient, data);
      if ((data?.notify_ids ?? []).length > 0) last = { data, section, role };
    }
    if (last) {
      const label = await readIpasLabel(id, last.data?.ipas);
      const note = stageNotification(last.data?.stage ?? IPAS_SIGNOFF_STAGE.SECTION_PREPARED, {
        label,
        section: last.section,
        role: last.role,
      });
      await Promise.all(
        [...recipients.keys()].map((recipient_id) =>
          notificationService.createNotification({
            recipient_id,
            sender_id: last.data?.signoff?.signed_by ?? null,
            type: note.type,
            title: note.title,
            message: note.message,
            reference_id: id,
          }),
        ),
      );
    }
    return { given, notified: recipients.size };
  },

  /**
   * Filing's one "Check" (Received, Noted and Checked together), by anyone on
   * one of those three lists, once sections 1, 2, 3 and Logistics are signed.
   * Tells the Approved list. Returns { notified }.
   */
  async signCheck(id, { declineSignature = false } = {}) {
    const { data, error } = await supabase.rpc("ipas_sign_check", {
      p_ipas_id: id,
      p_decline_signature: Boolean(declineSignature),
    });
    if (error) throw error;
    const recipients = data?.notify_ids ?? [];
    if (recipients.length > 0) {
      const label = await readIpasLabel(id, data?.ipas);
      const note = stageNotification(IPAS_SIGNOFF_STAGE.APPROVE_READY, { label, section: 7, role: "checked" });
      await Promise.all(
        recipients.map((recipient_id) =>
          notificationService.createNotification({
            recipient_id,
            sender_id: data?.signoff?.signed_by ?? null,
            type: note.type,
            title: note.title,
            message: note.message,
            reference_id: id,
          }),
        ),
      );
    }
    return { notified: recipients.length };
  },

  /**
   * The required documents nobody has ticked on an IPAS: the document kinds that
   * match its Source (Import, Local or Both; documentation, filing or both) whose
   * row neither Purchasing nor Finance has ticked. Each is
   * { id, label, usedFor, appliesTo }. Filing warns about these and goes ahead on
   * confirm; the Approve dialog shows them.
   */
  async filingWarnings(id) {
    return (await readFilingState(id)).warnings;
  },

  /**
   * The payments Filing is waiting on (#1124): on a foreign-currency IPAS, every payment whose
   * "Pesos taken from the bank" is blank, one phrase each ("Down payment of USD 500.00 on Nov 19,
   * 2026"). Empty on a peso IPAS. The list comes from the database, the same one that refuses
   * Approve and file while any are named.
   */
  async paymentsWaitingForPesos(id) {
    const { data, error } = await supabase.rpc("ipas_payments_waiting_for_pesos", { p_ipas_id: id });
    if (error) throw error;
    return data ?? [];
  },

  /** The asks still open on an IPAS, as phrases: Filing waits for them (#1644). */
  async openAsks(id) {
    const { data, error } = await supabase.rpc("ipas_open_asks", { p_ipas_id: id });
    if (error) throw error;
    return data ?? [];
  },

  /**
   * Reopens a filed IPAS (Super Admin only: the database refuses everyone else),
   * with a reason that is kept in history. Clears section 7's sign-offs and
   * returns the IPAS to open; sections 1 and 3 stay approved. Returns
   * { ipas, clearedRoles }.
   */
  async reopen(id, reason) {
    const why = (reason || "").trim();
    if (!why) throw new IpasError(IPAS_ERROR.INVALID, "Give the reason this IPAS is being reopened.");
    const { data, error } = await supabase.rpc("ipas_reopen", { p_ipas_id: id, p_reason: why });
    if (error) throw error;
    return { ipas: data?.ipas ?? null, clearedRoles: data?.cleared_roles ?? [] };
  },

  /**
   * Returns a section with a reason (the Return). Section 1 or 3: clears its
   * live Prepared and Approved (kept as history), clears section 4's live
   * Received, Noted and Checked with them, and notifies whoever prepared it and
   * whoever gave those. Section 7: while it is open and the IPAS isn't filed,
   * clears the live Received, Noted and Checked and notifies whoever gave them.
   * Only a signer of that section may (section 7: anyone on a section 7 list);
   * the database refuses anyone else, a Super Admin off the list included, and
   * a section with nothing signed. The reason is required and is in the
   * notification.
   *
   * Returns { clearedRoles, clearedSection7, notified }.
   */
  async sendBack(id, section, reason) {
    requireSendBackSection(section);
    const why = (reason || "").trim();
    if (!why) throw new IpasError(IPAS_ERROR.INVALID, "Give a reason, so the people who signed know what to fix.");

    const { data, error } = await supabase.rpc("ipas_send_back", {
      p_ipas_id: id,
      p_section: section,
      p_reason: why,
    });
    if (error) throw error;

    const clearedSection7 = data?.cleared_section_7 ?? [];
    const notified = await notifyAbout(id, data, {
      type: IPAS_NOTIFICATION.SENT_BACK,
      title: "IPAS returned",
      message: (label) =>
        `${label}: section ${ipasSectionLabel(section)} was returned. ${why}` +
        (clearedSection7.length > 0 ? ` Section ${ipasSectionLabel("filing")} sign-offs were cleared with it.` : ""),
    });

    return { clearedRoles: data?.cleared_roles ?? [], clearedSection7, notified };
  },

  /**
   * Takes back one section's Approved (section 1 or 3) with a reason. Prepared
   * stays, so the section waits for an approver again. Section 4's live
   * Received, Noted and Checked are cleared with it. Whoever approved it (when
   * not the person undoing) and whoever gave those are told.
   *
   * Returns { clearedSection7, notified }.
   */
  async undoApproval(id, section, reason) {
    if (!IPAS_UNDO_APPROVAL_SECTIONS.includes(section)) {
      throw new IpasError(IPAS_ERROR.INVALID, `Only sections ${ipasSectionNo(1)}, ${ipasSectionNo(3)} and ${ipasSectionNo(6)} have an approval to undo.`);
    }
    const why = (reason || "").trim();
    if (!why) throw new IpasError(IPAS_ERROR.INVALID, "Give a reason, so the approver knows why.");

    const { data, error } = await supabase.rpc("ipas_undo_approval", {
      p_ipas_id: id,
      p_section: section,
      p_reason: why,
    });
    if (error) throw error;

    const clearedSection7 = data?.cleared_section_7 ?? [];
    const notified = await notifyAbout(id, data, {
      type: IPAS_NOTIFICATION.APPROVAL_UNDONE,
      title: "IPAS approval undone",
      message: (label) =>
        `${label}: the approval of section ${ipasSectionLabel(section)} was undone. ${why}` +
        (clearedSection7.length > 0 ? ` Section ${ipasSectionLabel("filing")} sign-offs were cleared with it.` : ""),
    });

    return { clearedSection7, notified };
  },

  /**
   * The IPAS waiting on this person's signature, oldest waiting first, each as
   *   { id, ipasId, number, poNumber, supplier, purpose, priority, total,
   *     currency, section, role, preparedBy: { id, name, avatarPath },
   *     preparedAt, readyAt, steps }
   *
   * Sections 1 and 3: for each whose approval list they are on, an open IPAS
   * that is Prepared but not Approved and wasn't prepared by them (they can't
   * approve their own). `role` is "approved"; `id` is "<ipas>:<section>".
   *
   * Section 7 (#248): an open IPAS whose sections 1, 2 and 3 are approved and whose
   * next step is one they are on the list for: the merged Check (role "checked")
   * for anyone on the Received, Noted or Checked list, then Approved once it is
   * given. `role` is that step and `id` is "<ipas>:7:<role>".
   * `preparedBy` and `preparedAt` (and `readyAt`, the same moment) are who
   * made it ready and when, which is what the queue's clock runs from; `steps`
   * is section 7's four sign-offs for the review sheet's chain.
   */
  async pendingSignoffsFor(employeeId) {
    if (!employeeId) return [];

    const { data: memberships, error: listError } = await supabase
      .from("ipas_signer_lists")
      .select("list_key")
      .eq("employee_id", employeeId);
    if (listError) throw listError;

    const keys = new Set((memberships || []).map((m) => m.list_key));
    const firstSections = IPAS_PRE_FILING_SECTIONS.filter((section) => keys.has(IPAS_APPROVAL_LIST[section]));
    const sevenRoles = IPAS_SECTION_7_ROLES.filter((role) => keys.has(IPAS_SECTION_7_LIST[role]));
    const sevenCheckRoles = sevenRoles.filter((role) => role !== IPAS_SIGNOFF_ROLE.APPROVED);
    if (firstSections.length === 0 && sevenRoles.length === 0) return [];

    // Section 7 reads sections 1, 3 and 6 too: it opens on their approvals.
    const sections = sevenRoles.length > 0 ? [...new Set([...IPAS_SIGNOFF_SECTIONS, ...firstSections])] : firstSections;
    // Only open IPAS can be waiting on anyone, so only their sign-offs are read (#928):
    // the filed ones' history would otherwise grow this read forever.
    // Paged: many open IPAS together carry more than the 1,000 sign-offs one read returns.
    const rows = await fetchAllRows(() =>
      supabase
        .from("ipas_signoffs")
        .select(`${SIGNOFF_SELECT}, open_ipas:ipas!ipas_signoffs_ipas_id_fkey!inner(state)`)
        .is("cleared_at", null)
        .in("section", sections)
        .eq("open_ipas.state", IPAS_STATE.OPEN)
        .order("id"),
    );

    const byIpas = new Map();
    for (const row of rows || []) {
      const entry = byIpas.get(row.ipas_id) ?? new Map();
      entry.set(`${Number(row.section)}/${row.role}`, row);
      byIpas.set(row.ipas_id, entry);
    }

    const waiting = [];
    for (const [ipasId, live] of byIpas) {
      for (const section of firstSections) {
        const prepared = live.get(`${section}/prepared`);
        if (prepared && !live.get(`${section}/approved`) && prepared.signed_by !== employeeId) {
          waiting.push({
            ipasId,
            id: `${ipasId}:${section}`,
            section,
            role: IPAS_SIGNOFF_ROLE.APPROVED,
            madeReady: prepared,
          });
        }
      }

      if (sevenRoles.length > 0) {
        const openers = [live.get("1/approved"), live.get("3/approved"), live.get("6/approved")];
        if (openers.every(Boolean) && !live.get("7/approved")) {
          const received = live.get("7/received");
          const noted = live.get("7/noted");
          const checked = live.get("7/checked");
          const latest = (...signoffs) =>
            signoffs.reduce((a, b) => (String(a.signed_at) >= String(b.signed_at) ? a : b));
          // One "Check" (Received, Noted and Checked together, ipas_sign_check): anyone on
          // any of the three lists is offered it until it is given (#1173); then the
          // Approved list is asked to approve and file. It rides on the Checked role.
          const ready = [];
          if (!(received && noted && checked)) ready.push([IPAS_SIGNOFF_ROLE.CHECKED, latest(...openers)]);
          else ready.push([IPAS_SIGNOFF_ROLE.APPROVED, latest(received, noted, checked)]);
          const steps = IPAS_SECTION_7_ROLES.map((role) => ({
            role,
            label: IPAS_SIGNOFF_ROLE_LABELS[role],
            signoff: live.get(`7/${role}`) ? shapeSignoff(live.get(`7/${role}`)) : null,
          }));
          for (const [role, madeReady] of ready) {
            if (role === IPAS_SIGNOFF_ROLE.CHECKED ? sevenCheckRoles.length === 0 : !sevenRoles.includes(role)) continue;
            waiting.push({ ipasId, id: `${ipasId}:7:${role}`, section: 7, role, madeReady, steps });
          }
        }
      }
    }
    if (waiting.length === 0) return [];

    // Chunks of ids: a backlog of a few hundred IPAS in one address was refused as too long.
    const ipasRows = await fetchAllRowsIn([...new Set(waiting.map((entry) => entry.ipasId))], (ids) =>
      supabase
        .from("ipas")
        .select("id, number, po_number, purpose, priority, state, odoo_copy, pi_qt_amount")
        .in("id", ids)
        .eq("state", IPAS_STATE.OPEN)
        .order("id"),
    );
    const ipasById = new Map(ipasRows.map((ipas) => [ipas.id, ipas]));
    const documentsByIpas = await readFilesForReview([...ipasById.keys()]);

    return waiting
      .filter((entry) => ipasById.has(entry.ipasId))
      .map((entry) => {
        const ipas = ipasById.get(entry.ipasId);
        const madeReady = shapeSignoff(entry.madeReady);
        return {
          id: entry.id,
          ipasId: ipas.id,
          number: ipas.number,
          poNumber: ipas.po_number,
          supplier: ipasSupplier(ipas),
          purpose: ipas.purpose,
          priority: ipas.priority,
          // The PO total with tax, as the record shows it (an old copy falls back to its line subtotals).
          total: odooPoTotal(ipas.odoo_copy)?.total ?? 0,
          currency: ipasCurrency(ipas),
          // The Supplier bill check's figures (#603): the review warns beside section 1's Approve.
          figures: ipasFigures(ipas),
          section: entry.section,
          role: entry.role,
          preparedBy: madeReady.signedBy,
          preparedAt: madeReady.signedAt,
          readyAt: madeReady.signedAt,
          steps: entry.steps ?? null,
          // The documents that hold files, each with its files, for the reviewer (#1153).
          documents: documentsByIpas.get(ipas.id) ?? [],
        };
      })
      .sort((a, b) => String(a.readyAt).localeCompare(String(b.readyAt)));
  },

  // ── The signer lists (#247) ──────────────────────────────────────────────

  /**
   * Who may give each sign-off after Prepared: `{ [list_key]: [{ id, employeeId,
   * name, avatarPath, callSign }] }`, every key present (empty when nobody is
   * on it), in the order people were added. Readable by anyone who reads IPAS.
   */
  async getSignerLists() {
    const { data, error } = await supabase
      .from("ipas_signer_lists")
      .select("id, list_key, employee_id, place, created_at, employee:employees!ipas_signer_lists_employee_id_fkey(id, name, avatar_path, call_sign)")
      .order("created_at", { ascending: true });
    if (error) throw error;

    // The Transmittal staff lists (#252) live in the same table.
    const lists = Object.fromEntries(SIGNER_LIST_KEYS.map((key) => [key, []]));
    for (const row of data || []) {
      if (!lists[row.list_key]) continue;
      lists[row.list_key].push({
        id: row.id,
        employeeId: row.employee_id,
        name: row.employee?.name ?? null,
        avatarPath: row.employee?.avatar_path ?? null,
        callSign: row.employee?.call_sign ?? null,
        // Only a list whose people have places (Commission Final Approvers) has one.
        ...(row.place && { place: row.place }),
      });
    }
    return lists;
  },

  /**
   * Replaces one signer list with exactly the given employees, in one step
   * (`ipas_set_signer_list`): Super Admins only, the database refuses everyone
   * else. Each person added or removed is written to the signer-list log.
   * Nobody's past sign-offs change. Returns the list as `getSignerLists` gives it.
   */
  async setSignerList(listKey, employeeIds = []) {
    requireOneOf(listKey, SIGNER_LIST_KEYS, "That isn't a sign-off list.");
    // A list with places keeps its gaps: null is an empty place.
    const wanted = APPROVER_LIST_PLACES[listKey] ? employeeIds : [...new Set((employeeIds || []).filter(Boolean))];

    const { error } = await supabase.rpc("ipas_set_signer_list", {
      p_list_key: listKey,
      p_employee_ids: wanted,
    });
    if (error) throw error;

    return (await ipasService.getSignerLists())[listKey];
  },

  /**
   * Who changed the sign-off lists, newest first (Super Admins read it):
   * `[{ id, listKey, action: "added" | "removed" | "moved", place?, employeeId, employeeName,
   * actorId, actorName, at }]`. `limit` defaults to the last 20 changes.
   */
  async getSignerListLog({ limit = 20 } = {}) {
    const { data, error } = await supabase
      .from("ipas_signer_list_log")
      .select(
        "id, list_key, action, employee_id, actor_id, place, created_at, employee:employees!ipas_signer_list_log_employee_id_fkey(name), actor:employees!ipas_signer_list_log_actor_id_fkey(name)",
      )
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;

    return (data || []).map((row) => ({
      id: row.id,
      listKey: row.list_key,
      action: row.action,
      employeeId: row.employee_id,
      employeeName: row.employee?.name ?? null,
      actorId: row.actor_id,
      actorName: row.actor?.name ?? null,
      at: row.created_at,
      ...(row.place && { place: row.place }),
    }));
  },

  // ── The SOR's summary ────────────────────────────────────────────────────

  /**
   * The Project IPAS naming an SOR, as a summary, for anyone who can read the
   * SOR (#249). Each row: `{ id, number, poNumber, supplier, purpose, state,
   * status, statusReachedOn, onHold, directDelivery, computationStatus,
   * signoffs[{ section, name, steps[{ role, label, done }] }] }`. It carries no
   * payments, charges, bank details or Landed Cost: the database's function
   * returns none, so a Deal Team member with no Purchasing or Finance access
   * can be shown it. No SOR access, or no IPAS, is an empty list.
   *
   * Whether the caller may open the full IPAS is the screen's to say
   * (`canReadIpas`); the full IPAS is gated by the database either way.
   */
  async summariesForSor(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase.rpc("ipas_summaries_for_sor", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return shapeIpasSummaries(data);
  },

  // ── Changes ──────────────────────────────────────────────────────────────

  /**
   * Changes an open IPAS's Purpose (#242). Its SORs are fixed when it is raised
   * (#551): the database refuses a different SOR list, and a Purpose that doesn't
   * fit the SORs it has (a Project has SORs, any other Purpose none). Returns the row.
   */
  async setPurpose(id, purpose) {
    requireOneOf(purpose, IPAS_PURPOSES, "Pick a Purpose.");
    const { data, error } = await supabase.rpc("ipas_set_purpose_and_sors", {
      p_ipas_id: id,
      p_purpose: purpose,
      p_sor_ids: null,
    });
    if (error) throw error;
    return data;
  },

  /**
   * Cancels an open IPAS, by hand, with a reason. The number is kept and the
   * IPAS stays readable; the PO is free for a new IPAS. A filed IPAS must be
   * reopened first (the database refuses it). Returns the row.
   */
  async cancel(id, reason) {
    const why = (reason || "").trim();
    if (!why) throw new IpasError(IPAS_ERROR.INVALID, "Give a reason for cancelling.");
    const { data, error } = await supabase.rpc("ipas_cancel", { p_ipas_id: id, p_reason: why });
    if (error) throw error;
    return data;
  },

  /**
   * Marks the S0 warning (the IPAS names an SOR the PO doesn't) checked, with a
   * required reason. Purchasing access, open IPAS; writes a history event and the
   * warning stops showing. Returns the row.
   */
  async markSorWarningChecked(id, references, reason) {
    const why = (reason || "").trim();
    if (!why) throw new IpasError(IPAS_ERROR.INVALID, "Give the reason the S0 warning is fine.");
    const { data, error } = await supabase.rpc("ipas_mark_sor_warning_checked", {
      p_ipas_id: id,
      p_references: references ?? [],
      p_reason: why,
    });
    if (error) throw error;
    return data;
  },

  /**
   * Puts an open IPAS On-Hold, or clears it (#597). The one write the IPAS Status
   * has: every other step is worked out. Purchasing access or Finance access; a
   * filed or cancelled IPAS is refused by the database. `note` is optional and
   * only kept while on hold. Each change is an IPAS history event. Returns the row.
   */
  async setOnHold(id, onHold, note = "") {
    const { data, error } = await supabase.rpc("ipas_set_on_hold", {
      p_ipas_id: id,
      p_on_hold: onHold === true,
      p_note: onHold === true ? (note || "").trim() || null : null,
    });
    if (error) throw error;
    return data;
  },
};

function requireSignoffSection(section) {
  if (!IPAS_SIGNOFF_SECTIONS.includes(section) && section !== IPAS_LOGISTICS_SECTION) {
    throw new IpasError(
      IPAS_ERROR.INVALID,
      `Sections ${ipasSectionNo(1)}, ${ipasSectionNo(3)}, ${ipasSectionNo(6)} and ${ipasSectionNo(7)} are signed off.`,
    );
  }
}

/** Sections 1, 3, 6 and 7 are returned (shown as 1, 2, 3 and 4). */
function requireSendBackSection(section) {
  if (!IPAS_SEND_BACK_SECTIONS.includes(section)) {
    throw new IpasError(IPAS_ERROR.INVALID, `Only sections ${ipasSectionNo(1)}, ${ipasSectionNo(3)}, ${ipasSectionNo(6)} and ${ipasSectionNo(7)} can be returned.`);
  }
}

/** The notification a stage of `ipas_sign` sends to the next list. */
function stageNotification(stage, { label, section, role }) {
  switch (stage) {
    case IPAS_SIGNOFF_STAGE.RECEIVED_READY:
      return {
        type: IPAS_NOTIFICATION.SECTION_7_READY,
        title: "IPAS ready to receive",
        message: `${label}: sections ${ipasSectionNo(1)}, ${ipasSectionNo(3)} and ${ipasSectionNo(6)} are approved. Section ${ipasSectionNo(7)} is ready for Received.`,
      };
    case IPAS_SIGNOFF_STAGE.NOTED_CHECKED_READY:
      return {
        type: IPAS_NOTIFICATION.SECTION_7_READY,
        title: "IPAS ready to note and check",
        message: `${label}: received. Section ${ipasSectionNo(7)} is ready for Noted and Checked.`,
      };
    case IPAS_SIGNOFF_STAGE.APPROVE_READY:
      return {
        type: IPAS_NOTIFICATION.SECTION_7_READY,
        title: "IPAS ready to approve and file",
        message: `${label}: noted and checked. Approved in section ${ipasSectionNo(7)} files the IPAS.`,
      };
    default:
      return {
        type: IPAS_NOTIFICATION.SIGNOFF_READY,
        title: "IPAS ready for approval",
        message: `${label}: section ${ipasSectionNo(section)} (${ipasSectionName(section)}) is ${IPAS_SIGNOFF_ROLE_LABELS[role].toLowerCase()} and waits for your approval.`,
      };
  }
}

/**
 * An IPAS's document rows, each with its files (#1153) as `files`. The files come in a second query for
 * the documents' ids, so a document with none gets an empty list.
 */
async function readDocumentsWithFiles(ipasId) {
  const documents = await supabase.from("ipas_documents").select("*").eq("ipas_id", ipasId).order("created_at", { ascending: true });
  if (documents.error || !documents.data?.length) return documents;
  return { ...documents, data: await attachFiles(documents.data) };
}

async function attachFiles(documents) {
  // Chunks of ids, each read page by page: many IPAS together have hundreds of documents.
  const data = await fetchAllRowsIn(documents.map((d) => d.id), (ids) =>
    supabase
      .from("ipas_document_files")
      .select("*, creator:employees!ipas_document_files_created_by_fkey(id, name)")
      .in("document_id", ids)
      .order("created_at", { ascending: true })
      .order("id"),
  );
  data.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const byDocument = new Map();
  for (const file of data) byDocument.set(file.document_id, [...(byDocument.get(file.document_id) ?? []), file]);
  return documents.map((d) => ({ ...d, files: byDocument.get(d.id) ?? [] }));
}

/** Per IPAS id, its documents that hold at least one file: `[{ id, label, files: [{ id, url, fileName }] }]`. */
async function readFilesForReview(ipasIds) {
  const out = new Map();
  if (ipasIds.length === 0) return out;
  const [documents, options] = await Promise.all([
    fetchAllRowsIn(ipasIds, (ids) =>
      supabase.from("ipas_documents").select("*").in("ipas_id", ids).order("created_at", { ascending: true }).order("id"),
    ),
    supabase.from("ipas_options").select("*"),
  ]);
  if (options.error) throw options.error;
  if (!documents.length) return out;
  // Chunks come back one after another: keep the documents oldest first across them.
  documents.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const shaped = shapeDocuments(await attachFiles(documents), options.data || []);
  for (const doc of shaped) {
    if (!doc.hasFile) continue;
    out.set(doc.ipas_id, [...(out.get(doc.ipas_id) ?? []), { id: doc.id, label: doc.label, files: doc.files }]);
  }
  return out;
}

/**
 * What Filing looks at on one IPAS: whether its Approved could file (costs
 * complete, Received, Noted and Checked given) and the required documents nobody
 * has ticked. One read each; nothing is written.
 */
async function readFilingState(id) {
  const [ipas, documents, options, signoffs] = await Promise.all([
    supabase.from("ipas").select("id, source, state, computation_status").eq("id", id).maybeSingle(),
    readDocumentsWithFiles(id),
    supabase.from("ipas_options").select("*"),
    supabase
      .from("ipas_signoffs")
      .select("section, role")
      .eq("ipas_id", id)
      .eq("section", 7)
      .is("cleared_at", null),
  ]);
  for (const result of [ipas, documents, options, signoffs]) {
    if (result.error) throw result.error;
  }
  if (!ipas.data) throw new IpasError(IPAS_ERROR.INVALID, "That IPAS isn't there.");

  const given = new Set((signoffs.data || []).map((row) => row.role));
  const ready =
    ipas.data.state === IPAS_STATE.OPEN &&
    isLandedCostFinal(ipas.data.computation_status) &&
    [IPAS_SIGNOFF_ROLE.RECEIVED, IPAS_SIGNOFF_ROLE.NOTED, IPAS_SIGNOFF_ROLE.CHECKED].every((role) => given.has(role));
  const shaped = shapeDocuments(documents.data || [], options.data || []);
  return { ready, warnings: unfiledRequiredDocuments(shaped, ipas.data.source) };
}

/**
 * Tells everyone an RPC's `notify_ids` names, except the person who acted, with
 * `message(label)` as the text. Returns how many were told.
 */
async function notifyAbout(id, data, { type, title, message }) {
  const senderId = data?.actor_id ?? null;
  const recipients = (data?.notify_ids ?? data?.preparer_ids ?? []).filter((recipient) => recipient !== senderId);
  if (recipients.length === 0) return 0;
  const label = await readIpasLabel(id, data?.ipas);
  const text = message(label);
  await Promise.all(
    recipients.map((recipient_id) =>
      notificationService.createNotification({
        recipient_id,
        sender_id: senderId,
        type,
        title,
        message: text,
        reference_id: id,
      }),
    ),
  );
  return recipients.length;
}

/** "TGIPAS_052 (P02552)" for a notification, from the RPC's row or one read. */
async function readIpasLabel(id, row) {
  let ipas = row;
  if (!ipas?.number) {
    const { data } = await supabase.from("ipas").select("number, po_number").eq("id", id).maybeSingle();
    ipas = data;
  }
  return ipas?.number ? `${ipas.number} (${ipas.po_number})` : "An IPAS";
}

/**
 * A row of `ipas_find_sors` / `ipas_recent_sors` (the locked SOR summary,
 * never the customer): the SOR number (`sor_code`, SOR-198), the SO number
 * (`sales_reference`, null until Odoo has a sales order), project and Stage.
 */
function sorSummaryOf(sor) {
  return {
    id: sor.opportunity_id,
    sor_code: sor.sor_code ?? null,
    sales_reference: sor.sales_reference ?? null,
    project_title: sor.project_title,
    current_stage_name: sor.current_stage_name,
  };
}

function unavailable(po) {
  return new IpasError(
    IPAS_ERROR.ODOO_UNAVAILABLE,
    `Couldn't check ${po} against Odoo just now. The Odoo PO may well exist — try again in a moment.`,
  );
}

/** A payment form's values as the RPC's arguments. Refuses half-typed input with a sentence. */
function paymentArgs(payment, isPhpPo) {
  const { kind, paidOn, amount, percentOfOrder, forexRate, phpDebited, chargeFeePhp, docStampPhp, miscFeePhp, methodId, methodIsOthers, methodOther, checkNo, proofUrl, proofUrls, askId } = payment || {};
  requireOneOf(kind, IPAS_PAYMENT_KINDS, "Pick the kind of payment.");
  if (!isIsoDate(paidOn)) throw new IpasError(IPAS_ERROR.INVALID, "Give the date of the payment.");

  const amountRead = parseAmountInput(amount);
  if (!amountRead.ok || amountRead.value === null || amountRead.value <= 0) {
    throw new IpasError(IPAS_ERROR.INVALID, "The amount must be a number more than zero.");
  }

  const percentRead = percentApplies(kind) ? parsePercentInput(percentOfOrder) : { ok: true, value: null };
  if (!percentRead.ok) throw new IpasError(IPAS_ERROR.INVALID, PERCENT_ERROR);

  const rateRead = parseAmountInput(forexRate);
  if (!rateRead.ok) throw new IpasError(IPAS_ERROR.INVALID, "The forex rate paid must be a number.");
  // Blank is allowed (#604): Landed Cost is an estimate until the rate is in.
  if (!isPhpPo && rateRead.value !== null && rateRead.value <= 0) {
    throw new IpasError(IPAS_ERROR.INVALID, "The forex rate paid must be more than zero, or left blank until the bank statement arrives.");
  }

  // Pesos typed from the bank paper (#1278) are stored as they are and replace any stored rate.
  const pesosRead = parseAmountInput(phpDebited);
  if (!pesosRead.ok) throw new IpasError(IPAS_ERROR.INVALID, "The pesos taken from the bank must be a number.");
  if (!isPhpPo && pesosRead.value !== null && pesosRead.value <= 0) {
    throw new IpasError(IPAS_ERROR.INVALID, "The pesos taken from the bank must be more than zero, or left blank until the bank statement arrives.");
  }
  const kept = pesosReplaceRate(phpDebited, forexRate);

  const fees = [
    ["The bank charge", chargeFeePhp],
    ["The doc stamp", docStampPhp],
    ["The misc fee", miscFeePhp],
  ].map(([label, raw]) => {
    const read = parseAmountInput(raw);
    if (!read.ok) throw new IpasError(IPAS_ERROR.INVALID, `${label} must be a number.`);
    return read.value ?? 0;
  });
  if (!methodId) throw new IpasError(IPAS_ERROR.INVALID, "Pick the payment method.");
  // "Others" needs what the method was (#1211); the database checks it again.
  const typedMethod = (methodOther || "").trim();
  if (methodIsOthers && !typedMethod) throw new IpasError(IPAS_ERROR.INVALID, "Type the payment method when it is Others.");
  const proofList = (Array.isArray(proofUrls) ? proofUrls : proofUrl ? [proofUrl] : []).map((url) => String(url).trim()).filter(Boolean);

  // One RPC writes the payment, its pesos (amount x rate, worked out in the database) and the fees
  // together, so a failure can't leave a half-saved payment.
  return {
    p_kind: kind,
    p_paid_on: paidOn,
    p_amount: amountRead.value,
    p_percent_of_order: percentRead.value,
    p_forex_rate: isPhpPo ? null : kept.rate,
    p_php_debited: isPhpPo ? null : kept.pesos,
    p_doc_stamp_php: fees[1],
    p_misc_fee_php: fees[2],
    // charge_fee_php holds every fee: bank charge + doc stamp + misc (#708).
    p_charge_fee_php: sumPesos(fees),
    p_method_id: methodId,
    p_check_no: (checkNo || "").trim() || null,
    p_proof_url: proofList[0] ?? null,
    p_method_other: methodIsOthers ? typedMethod : null,
    p_proof_urls: proofList,
    // The open ask this payment pays (#1224); none closes nothing.
    p_ask_id: askId || null,
  };
}

function chargeArgs(charge) {
  const { kindId, chargedOn, amountPhp } = charge || {};
  if (!kindId) throw new IpasError(IPAS_ERROR.INVALID, "Pick the kind of charge.");
  if (!isIsoDate(chargedOn)) throw new IpasError(IPAS_ERROR.INVALID, "Give the date of the charge.");
  const read = parseAmountInput(amountPhp);
  if (!read.ok || read.value === null || read.value <= 0) {
    throw new IpasError(IPAS_ERROR.INVALID, "The amount must be a number more than zero.");
  }
  return { p_kind_id: kindId, p_charged_on: chargedOn, p_amount_php: read.value };
}

/**
 * An IPAS's bank details, and whether the caller may read them. A caller the
 * database refuses gets no row (row level security), never an error, so
 * `ipas_can_read_bank_details` is what tells "none typed" from "not yours". If
 * it can't be asked, the section stays hidden rather than guessing.
 */
async function readBankDetails(id) {
  const [rows, allowed] = await Promise.all([
    supabase.from("ipas_bank_details").select("*").eq("ipas_id", id).maybeSingle(),
    supabase.rpc("ipas_can_read_bank_details"),
  ]);
  if (rows.error) throw rows.error;
  const canRead = allowed.error ? false : allowed.data === true;
  return {
    canRead,
    bankDetails: canRead ? shapeBankDetails(rows.data) : null,
    accountCheck: canRead ? await ipasAccountCheckService.state(id) : null,
  };
}

function failedRefresh(reason, message, fetchedAt) {
  return { ok: false, reason, message, fetchedAt };
}

function requireOverridable(field) {
  if (!Object.hasOwn(IPAS_OVERRIDE_FIELDS, field)) {
    throw new IpasError(
      IPAS_ERROR.INVALID,
      "Only Entity, Source Doc. and Analytic Dist. can be overridden. Fix anything else in Odoo.",
    );
  }
}

function requireOneOf(value, allowed, message) {
  if (!allowed.includes(value)) throw new IpasError(IPAS_ERROR.INVALID, message);
}

function requireSorsFitPurpose(purpose, sorIds) {
  const count = new Set(sorIds || []).size;
  if (purpose !== IPAS_PURPOSE.PROJECT && count > 0) {
    throw new IpasError(
      IPAS_ERROR.INVALID,
      "An Inventory, Supplies or Events IPAS can't name an SOR. Put the note in Remarks.",
    );
  }
}

/** `ipas_sor_headers` as a Map of ipas id -> its SOR header rows. */
async function readSorHeaders(ipasIds) {
  const byIpas = new Map();
  if (!ipasIds?.length) return byIpas;
  // In pages: a long IPAS list has more than 1,000 SOR header rows.
  const data = await fetchAllRows(() =>
    supabase
      .rpc("ipas_sor_headers", { p_ipas_ids: ipasIds })
      // The function's own order (SOR reference, then code), with the ids to make it unique for paging.
      .order("sales_reference", { ascending: true, nullsFirst: false })
      .order("sor_code")
      .order("ipas_id")
      .order("opportunity_id"),
  );
  for (const row of data) {
    const list = byIpas.get(row.ipas_id) ?? [];
    list.push(row);
    byIpas.set(row.ipas_id, list);
  }
  return byIpas;
}
