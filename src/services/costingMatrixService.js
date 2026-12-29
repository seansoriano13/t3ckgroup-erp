import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";
import { REFUSAL } from "../constants/refusal";
import { ABC_MODE, BID_VERDICT, COMPLIANCE_NOTE_MAX, COMPLIANCE_REQUIREMENTS_ANSWER, COSTING_SIGNER_LIST, COSTING_TIER, DEFAULT_COSTING_SETTINGS, FINAL_ACQUIRE_PERCENT_HIGH, FINAL_ACQUIRE_PERCENT_LOW, STANDALONE_START_PROBLEM, SUPPLIER_ANSWER, bandRefusalMessage, readsBid, tierReadsBidDecision, tierReadsCost, tierReadsLandedCost, tierReadsSummary } from "../constants/costing";
import { DEFAULT_FINAL_ACQUIRE_PERCENT, abcSettingOf, offerSettingOf, applyPercentRows, projectExpensesTotal, complianceRollup, componentMarkup, componentTotals, costRowsTotals, costRowTotals, lineMarkup, lineTotals, markupPriceSum, landedCostRollup, matrixMarkup, matrixTotals, revenueComparison, revenueInputs, summary } from "../utils/costingMath";
import { shapeMatrixPage } from "../utils/costingMatrixPage";
import { numberOrNull } from "../utils/numberOrNull";
import { isS0Number, linesFromOdoo, normalizeS0, shapeStandalonePage } from "../utils/standaloneEvaluation";
import { odooService } from "./odooService";
import { privateFileService } from "./privateFileService";
import { summariseCompleteness } from "../constants/projectEvaluation";
import { sorLineChange } from "../utils/requestedItem";
import { canvassService } from "./canvassService";
import { shapeTechnicalList } from "../utils/technicalList";
import { brandProposal, supplierMismatch } from "../utils/canvassMath";

/**
 * The Costing Matrix (#267, spec #266). The database decides who may read and
 * write what; this service asks it and carries the answer.
 *
 * READS go through `costing_matrix_read`, which serves the caller's own columns
 * (their tier is resolved in the database, never passed in). A column the tier
 * may not read is ABSENT from the row, not null, and this service keeps it that
 * way: a Stage Participant's Tender Line has no `abc_unit` key at all. Every
 * figure computed here comes from `costingMath` over what arrived, so absent
 * input gives an absent figure.
 *
 * WRITES to the non-money tables go straight to the table (row policies and the
 * band trigger judge them); money goes through `costing_set_money`. A write
 * outside the caller's band throws a `CostingBandError` naming the column and
 * the bands that may write it, which the grid shows beside the cell.
 *
 * A matrix exists only once `costing_open_matrix` has run for the SOR (#462);
 * `get` returns null before that, which is a normal state and not an error.
 *
 * Components (#268) hang under a Tender Line and carry their unit costs in
 * `costing_component_costs`, a money table: Acquire is written by Purchasing, the Odoo
 * unit cost by Sales, Final Acquire and the markup factor by the Final Acquire list. A
 * bundle Component lists unpriced Inclusions. Cost-only rows (the Delivery Charge) sit
 * below the Tender Lines in `costing_cost_rows`, also a money table, and stay out of any
 * Tender Line's totals. A rule the database holds (an Inclusion only under a bundle, an
 * incharge on the Deal Team or with Purchasing access) surfaces as a `CostingRuleError`.
 *
 * The summary (#270) is worked here from what the tier received and only for the Closed Book
 * tier: the Final Acquire figures it needs reach no other tier, so every other tier's matrix has
 * no `summary` key at all. The rates it uses are `costing_settings`, a single row any signed-in
 * employee reads and Finance access or a Super Admin edits; the signer lists (who writes Final
 * Acquire) are readable by all and written by Super Admins.
 *
 * Markup (#269) is a factor on a Component's Acquire. The default factor sits on the matrix's money
 * row and a row may override it (`markup_factor`); both belong to the Final Acquire list and are read
 * by the Closed Book alone. Markup Price per unit is computed in the database so the price tier gets the
 * peso figure and never the factor. The named factors the business picks from are the presets
 * (`costing_markup_presets`), read and edited by Super Admins and the Final Acquire list. Achieved markup
 * is worked out here from what the tier received, which only the Closed Book has in full.
 *
 * The Evaluation of Specification (#271) is on the Component row: `setCompliance` writes the
 * verdict, its note and the recommended alternative (the Technical band: Purchasing access, or a
 * member of the SOR's evaluation group task), and `sign` approves the whole evaluation once
 * (the evaluation list, every Component with a verdict). A change to a specification or a
 * verdict clears the approval in the database, with a reason the history keeps.
 *
 * The Bid Decision (#320) is taken through `decideBid` and read through the same matrix read: Sales gets the
 * verdict and the reason (`bidDecision`), Closed Book also the Final Offer total and ABC total it was
 * stamped with, every other tier neither key.
 */

/**
 * A write refused by the band trigger. `table` and `column` are the registry's
 * names (`column` is "*" when adding or removing a row), `bands` the bands that
 * may write it (`["sales"]`), and `message` the same in words.
 */
export class CostingBandError extends Error {
  constructor({ table, column, bands }) {
    super(bandRefusalMessage(table, column, bands));
    this.name = "CostingBandError";
    this.table = table;
    this.column = column;
    this.bands = bands;
  }
}

const BAND_MESSAGE = /^costing_band:([a-z_]+)\.([a-z_*]+):([a-z_,]+)$/;

/** The typed error for a band refusal, or null when `error` is anything else. */
export function toBandError(error) {
  if (error?.code !== "42501") return null;
  const match = BAND_MESSAGE.exec(error.message ?? "");
  if (!match) return null;
  return new CostingBandError({ table: match[1], column: match[2], bands: match[3].split(",") });
}

/** A rule the database holds, in words ("An Inclusion can only sit under a bundle Component."). */
export class CostingRuleError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "CostingRuleError";
    this.code = code;
  }
}

const RULE_MESSAGE = /^costing_(?:inclusion|move_inclusion|incharge|technical|requirements|bid|team|line|cost_row|guess|suggest): (.+)$/;
// The CHECK on costing_components that wants a note whenever the verdict is Deviates (#271).
const DEVIATION_NOTE_CHECK = /costing_components_deviation_note_chk/;

/**
 * The typed error for a matrix rule refusal (a check violation, or a Bid Decision refused to someone who
 * may not take it), or null when `error` is anything else.
 */
export function toRuleError(error) {
  // A CHECK violation (23514), a rule a matrix function refuses (22023, #556), or a Bid Decision refused to someone who may not take it (42501).
  const ruleRefusal = error?.code === REFUSAL.INVALID && RULE_MESSAGE.test(error?.message ?? "");
  if (error?.code !== "23514" && !ruleRefusal && !(error?.code === REFUSAL.NOT_ALLOWED && /^costing_(?:bid|team|technical|requirements|guess|suggest): /.test(error?.message ?? ""))) return null;
  if (DEVIATION_NOTE_CHECK.test(error.message ?? "")) return new CostingRuleError("A deviation needs a note.", error.code);
  const match = RULE_MESSAGE.exec(error.message ?? "");
  if (!match) return null;
  const sentence = match[1].charAt(0).toUpperCase() + match[1].slice(1);
  return new CostingRuleError(sentence.endsWith(".") ? sentence : `${sentence}.`, error.code);
}

/** Throws the typed band or rule error when `error` is one, else the raw Supabase error. */
function fail(error) {
  throw toBandError(error) ?? toRuleError(error) ?? error;
}

/** Attaches one uploaded file (`{ url, fileName }`) to an answer through the named function (#1582, #1589). */
async function attachFile(rpc, componentId, { url = "", fileName = "" } = {}) {
  const { data, error } = await supabase.rpc(rpc, {
    p_component_id: componentId,
    p_url: (url || "").trim(),
    p_file_name: (fileName || "").trim() || null,
  });
  if (error) fail(error);
  return data;
}

/** Removes one file of an answer through the named function; its other files stay (#1582, #1589). */
async function detachFile(rpc, componentId, fileId) {
  const { data, error } = await supabase.rpc(rpc, { p_component_id: componentId, p_file_id: fileId });
  if (error) fail(error);
  return data;
}

function shapeCostCategory(row) {
  return { key: row.key, label: row.label, lowPct: Number(row.low_pct), highPct: Number(row.high_pct) };
}

/** The database's cost guide as the screen reads it; null stays null (the caller's tier is not sent it). */
export function shapeCostGuide(data) {
  if (!data) return null;
  return {
    finalOfferTotal: numberOrNull(data.final_offer_total),
    missingOffer: Number(data.missing_offer ?? 0),
    missingCost: Number(data.missing_cost ?? 0),
    categories: (data.categories ?? []).map((c) => ({
      key: c.key,
      label: c.label,
      lowPct: Number(c.low_pct),
      highPct: Number(c.high_pct),
      total: numberOrNull(c.total),
      sharePct: numberOrNull(c.share_pct),
      status: c.status ?? null,
    })),
    uncategorised: { total: numberOrNull(data.uncategorised?.total), sharePct: numberOrNull(data.uncategorised?.share_pct) },
  };
}

const blankToNull = (value) => (value === "" || value === undefined ? null : value);
/** Free text, blank (or only spaces) as nothing. */
const blankText = (value) => (value === null || value === undefined || String(value).trim() === "" ? null : value);
const COMPLIANCE_VERDICTS = ["complies", "deviates"];

/** The Tender Line's own columns a caller may change, from the service's camelCase fields. */
function lineColumns(fields) {
  const columns = {};
  if ("tenderSpecification" in fields) columns.tender_specification = fields.tenderSpecification ?? "";
  if ("unit" in fields) columns.unit = blankToNull(fields.unit);
  if ("quantity" in fields) columns.quantity = fields.quantity;
  // Sales or Purchasing names the Odoo product on a typed line (#720).
  if ("odooProductId" in fields) columns.odoo_product_id = blankToNull(fields.odooProductId);
  return columns;
}

/** The money columns of a Tender Line's price row. */
function priceColumns(fields) {
  const columns = {};
  if ("abcUnit" in fields) columns.abc_unit = blankToNull(fields.abcUnit);
  if ("finalOfferUnit" in fields) columns.final_offer_unit = blankToNull(fields.finalOfferUnit);
  return columns;
}

/** A Component's own columns from the service's camelCase fields. */
function componentColumns(fields) {
  const columns = {};
  if ("name" in fields) columns.name = fields.name ?? "";
  if ("offerSpecification" in fields) columns.offer_specification = blankToNull(fields.offerSpecification);
  if ("brand" in fields) columns.brand = blankToNull(fields.brand);
  if ("status" in fields) columns.status = blankToNull(fields.status);
  if ("availability" in fields) columns.availability = blankToNull(fields.availability);
  if ("source" in fields) columns.source = blankToNull(fields.source);
  if ("poRfqNo" in fields) columns.po_rfq_no = blankToNull(fields.poRfqNo);
  if ("isBundle" in fields) columns.is_bundle = Boolean(fields.isBundle);
  if ("quantity" in fields) columns.quantity = fields.quantity;
  if ("unit" in fields) columns.unit = blankToNull(fields.unit);
  if ("odooProductId" in fields) columns.odoo_product_id = blankToNull(fields.odooProductId);
  if ("salesInchargeId" in fields) columns.sales_incharge_id = blankToNull(fields.salesInchargeId);
  if ("purchasingInchargeId" in fields) columns.purchasing_incharge_id = blankToNull(fields.purchasingInchargeId);
  return columns;
}

/** The unit-cost columns of a Component or a cost-only row (money: written through `costing_set_money`). */
function costColumns(fields) {
  const columns = {};
  if ("acquireUnit" in fields) columns.acquire_unit = blankToNull(fields.acquireUnit);
  if ("odooUnit" in fields) columns.odoo_unit = blankToNull(fields.odooUnit);
  if ("finalAcquireUnit" in fields) columns.final_acquire_unit = blankToNull(fields.finalAcquireUnit);
  // #962: the line's own percent on the Odoo SRP (blank = the evaluation's), and whether Final Acquire is typed over the rule.
  if ("finalAcquirePercent" in fields) columns.final_acquire_percent = blankToNull(fields.finalAcquirePercent);
  if ("finalAcquireTyped" in fields) columns.final_acquire_typed = Boolean(fields.finalAcquireTyped);
  if ("markupFactor" in fields) columns.markup_factor = blankToNull(fields.markupFactor);
  if ("abcPct" in fields) columns.abc_pct = blankToNull(fields.abcPct);
  return columns;
}

/** An Inclusion's columns from the service's camelCase fields. */
function inclusionColumns(fields) {
  const columns = {};
  if ("heading" in fields) columns.heading = blankToNull(fields.heading);
  if ("description" in fields) columns.description = fields.description ?? "";
  if ("quantity" in fields) columns.quantity = fields.quantity;
  if ("unit" in fields) columns.unit = blankToNull(fields.unit);
  if ("completeness" in fields) columns.completeness = fields.completeness;
  return columns;
}

const groupBy = (rows, key) => {
  const groups = new Map();
  for (const row of rows ?? []) {
    const list = groups.get(row[key]) ?? [];
    list.push(row);
    groups.set(row[key], list);
  }
  return groups;
};

/** An Inclusion list under its headings, in the order each heading first appears. */
function groupInclusions(inclusions) {
  const groups = [];
  for (const inclusion of inclusions) {
    const heading = inclusion.heading ? inclusion.heading : null;
    let group = groups.find((g) => g.heading === heading);
    if (!group) {
      group = { heading, items: [] };
      groups.push(group);
    }
    group.items.push(inclusion);
  }
  return groups;
}

/** The four sign-offs the printed matrix carries, in the order it prints them (#274). */
export const SIGNOFF_ROLES = ["prepared", "costed", "evaluation_approved", "final_approved"];

/**
 * Where a sign-off stands (#271): `approved` is whether a live (uncleared) row exists, `signoff` that
 * row (who signed and when), and `cleared` the newest cleared one while there is no live one, so the
 * screen can say why the approval went (`cleared_reason`).
 */
export function signoffState(signoffs, role) {
  const ofRole = (signoffs ?? []).filter((s) => s.role === role);
  const live = ofRole.find((s) => !s.cleared_at) ?? null;
  const cleared = live
    ? null
    : ofRole.filter((s) => s.cleared_at).sort((a, b) => String(b.cleared_at).localeCompare(String(a.cleared_at)))[0] ?? null;
  return { approved: Boolean(live), signoff: live, cleared };
}

/**
 * The read shaped for the screen: Tender Lines numbered 1, 2, … with the price
 * columns merged in where the tier received them, each with its totals and what
 * its SOR line now says, and the matrix's totals. Each line carries its Components
 * (numbered 1.1, 1.2, with their costs merged in where the tier received them, their
 * totals and, for a bundle, its Inclusions under their headings and the Completeness
 * count); the cost-only rows come beneath, outside every line's totals.
 *
 * Closed Book only: `money` (Marketing and OPEX as typed), `rates` (the settings it used) and `summary`, worked by
 * `costingMath.summary` from the rates in `settings`. Any other tier gets none of the three.
 */
export function shapeMatrix(read, settings = null) {
  if (!read) return null;
  const tables = read.tables ?? {};
  const matrix = (tables.costing_matrices ?? [])[0] ?? null;
  // The matrix's money row exists for the Closed Book only: no key means the viewer was not sent it.
  const money = (tables.costing_matrix_money ?? [])[0] ?? null;
  const defaultFactor = money?.default_factor ?? null;
  const prices = new Map((tables.costing_tender_line_prices ?? []).map((p) => [p.tender_line_id, p]));

  const costsByComponent = new Map((tables.costing_component_costs ?? []).map((c) => [c.component_id, c]));
  const inclusionsByComponent = groupBy(tables.costing_inclusions, "component_id");
  const componentsByLine = groupBy(tables.costing_components, "tender_line_id");

  const signoffs = tables.costing_signoffs ?? [];

  // The S0 line most recently seen that was not itself included: the parent of the ₱0 lines after it.
  let parentLine = null;
  const tenderLines = (tables.costing_tender_lines ?? []).map((line, index) => {
    const { tender_line_id: _link, ...price } = prices.get(line.id) ?? {};
    // An S0 line priced at ₱0 is included in the line before it (#700): its ABC and Final Offer are ₱0, not blank.
    // Only a tier sent the S0 price can tell; a first line has no parent and stays a line of its own.
    const quoted = price.quotation_price_unit;
    const included = parentLine !== null && line.source === "sor_line" && quoted !== undefined && quoted !== null && Number(quoted) === 0;
    const merged = { ...line, ...price };
    if (included) {
      if ("abc_unit" in merged) merged.abc_unit = 0;
      if ("final_offer_unit" in merged) merged.final_offer_unit = 0;
    }
    const includedIn = included ? parentLine.id : null;
    if (!included) parentLine = line;
    const number = index + 1;
    // A Component's cost columns arrive in their own rows, and only the ones the tier may read.
    const components = (componentsByLine.get(line.id) ?? []).map((component, position) => {
      const { component_id: _owner, ...cost } = costsByComponent.get(component.id) ?? {};
      const row = { ...component, ...cost };
      const markup = componentMarkup(row, defaultFactor);
      const inclusions = inclusionsByComponent.get(component.id) ?? [];
      return {
        ...row,
        number: `${number}.${position + 1}`,
        totals: componentTotals(row),
        markup,
        inclusions,
        inclusionGroups: groupInclusions(inclusions),
        completeness: summariseCompleteness(inclusions),
      };
    });
    return {
      ...merged,
      number,
      included,
      includedIn,
      components,
      totals: lineTotals(merged, components),
      markup: lineMarkup(merged, components, defaultFactor),
      compliance: complianceRollup(components),
      sorChange: sorLineChange({ ...line, sorLine: line.sor_line_now }),
    };
  });

  // A cost-only row with no factor of its own is x1.00, not the matrix default.
  // A row typed as a percent of the ABC counts at that percent of the ABC total (#963).
  const abcSetting = abcSettingOf(matrix);
  // The Final Offer typed as one total (layout F, the sheet's way), the twin of the ABC setting.
  const offerSetting = offerSettingOf(matrix);
  const abcTotal = matrixTotals(tenderLines, abcSetting).abcTotal;
  const costRows = applyPercentRows(tables.costing_cost_rows ?? [], abcTotal).map((row, index) => ({
    ...row,
    number: index + 1,
    totals: costRowTotals(row),
    markup: componentMarkup(row, defaultFactor, { costOnly: true }),
  }));

  const shaped = {
    tier: read.tier,
    // #1107: false for a purchaser outside the Deal Team, the decider list and Super Admins; absent counts as visible.
    bidVisible: read.bid_visible !== false,
    bands: read.bands ?? [],
    matrixId: read.matrix_id,
    matrix,
    tenderLines,
    abc: abcSetting,
    offer: offerSetting,
    totals: matrixTotals(tenderLines, abcSetting, offerSetting),
    // Cost tiers only: no key means the viewer was not sent it (#702).
    importAddonPercent: matrix && "import_addon_percent" in matrix ? numberOrNull(matrix.import_addon_percent) : undefined,
    defaultFactor: money ? (defaultFactor === null ? null : Number(defaultFactor)) : undefined,
    defaultPresetId: money ? (money.default_preset_id ?? null) : undefined,
    // The evaluation's percent on the Odoo SRP (#962); no key means the viewer was not sent it.
    finalAcquirePercent: money ? Number(money.final_acquire_percent ?? DEFAULT_FINAL_ACQUIRE_PERCENT) : undefined,
    markup: matrixMarkup(tenderLines, costRows, defaultFactor, offerSetting),
    compliance: complianceRollup(tenderLines.flatMap((line) => line.components)),
    evaluation: signoffState(signoffs, "evaluation_approved"),
    // All four sign-offs (#274), each as signoffState; the print reads them and the screen's sign buttons.
    signoffs: Object.fromEntries(SIGNOFF_ROLES.map((role) => [role, signoffState(signoffs, role)])),
    costRows,
    costRowsTotals: costRowsTotals(costRows),
    projectExpensesTotal: projectExpensesTotal(costRows),
    costRowsMarkupTotal: markupPriceSum(costRows),
  };

  // The Bid Decision (#320): the tiers that read it get `bidDecision` (the live one, or null) and the
  // earlier cleared ones; any other tier gets neither key. The stamped figures are in it only for Closed Book.
  if (readsBid(shaped)) {
    const decisions = (tables.costing_bid_decisions ?? []).map(shapeBidDecision);
    shaped.bidDecision = decisions.find((d) => d.clearedAt === null) ?? null;
    shaped.bidDecisionHistory = decisions.filter((d) => d.clearedAt !== null).reverse();
    // A live Go locks the sheet (#704): every band reads as read-only, `allBands` keeps what the viewer could write.
    shaped.locked = shaped.bidDecision?.verdict === "go";
    if (shaped.locked) {
      shaped.allBands = shaped.bands;
      shaped.bands = [];
    }
  }

  if (tierReadsSummary(read.tier)) {
    shaped.money = money;
    shaped.rates = settings ?? DEFAULT_COSTING_SETTINGS;
    shaped.summary = summary({ tenderLines, costRows, money, abc: shaped.abc, offer: shaped.offer }, shaped.rates);
  }
  return shaped;
}

/**
 * A Bid Decision row as the screen uses it: verdict, reason, decider, date and, when it was cleared, when
 * and why. `finalOfferTotal` and `abcTotal` (the figures it was taken against) are set only when the row
 * carried them, which only the Closed Book tier's does: for everyone else the keys are absent.
 */
export function shapeBidDecision(row) {
  const decision = {
    id: row.id,
    verdict: row.verdict,
    reason: row.reason,
    decidedBy: row.decided_by ?? null,
    decidedAt: row.decided_at,
    clearedAt: row.cleared_at ?? null,
    clearedReason: row.cleared_reason ?? null,
    unlockedBy: row.unlocked_by ?? null,
  };
  if ("final_offer_total" in row) decision.finalOfferTotal = Number(row.final_offer_total);
  if ("abc_total" in row) decision.abcTotal = row.abc_total === null ? null : Number(row.abc_total);
  if ("planned_cost_total" in row) decision.plannedCostTotal = row.planned_cost_total === null ? null : Number(row.planned_cost_total);
  return decision;
}

/**
 * Adds the Canvass to each Component (#278): `canvass` ({ number, signed, winner }) or null, the
 * brand the winner proposes (`brandProposal`, null when none or already the Component's), and
 * `fromCanvass` ({ acquire, offerSpecification }) for the fields still marked as filled from a
 * Canvass. Names and brands only, no price, so every tier that reads the matrix gets it.
 */
async function withCanvass(shaped, opportunityId) {
  if (!shaped) return shaped;
  const components = shaped.tenderLines.flatMap((line) => line.components);
  const canvasses = await canvassService.listForComponents(components.map((c) => c.id));
  const byComponent = new Map(canvasses.map((c) => [c.component_id, c]));
  for (const component of components) {
    const canvass = byComponent.get(component.id) ?? null;
    component.canvass = canvass
      ? { id: canvass.id, number: canvass.number, signed: false, winner: canvass.winner }
      : null;
    component.brandProposal = brandProposal(component, canvass?.winner);
    component.fromCanvass = {
      acquire: Boolean(component.acquire_from_offer_id),
      offerSpecification: Boolean(component.offer_specification_from_offer_id),
    };
    // Values a winner filled while the Canvass has no winner now (it was un-picked): derived, not stored.
    component.canvassNoWinner = Boolean(
      canvass &&
        !canvass.winner &&
        (component.fromCanvass.acquire ||
          component.fromCanvass.offerSpecification ||
          (Array.isArray(component.documents) && component.documents.some((d) => d?.offer_id)) ||
          Boolean(component.brandProposal)),
    );
  }
  await attachSupplierMismatch(components, opportunityId);
  return shaped;
}

/**
 * Sets `supplierMismatch` on each Component (#281): `{ po, poSupplier, winner }` when its PO, read from
 * the IPAS's stored Odoo copy, is with a supplier other than the winning Offer's, else null. It only
 * reports; nothing is blocked. Names, no money, so every tier gets it.
 */
async function attachSupplierMismatch(components, opportunityId) {
  for (const component of components) component.supplierMismatch = null;
  // A covered winner (#2000) is only a letter: there is no name to compare with the PO's.
  const withWinner = components.filter((c) => c.canvass?.winner && !c.canvass.winner.covered && c.po_rfq_no);
  if (withWinner.length === 0 || !opportunityId) return;

  const { data: pos, error } = await supabase.rpc("canvass_po_suppliers", { p_opportunity_id: opportunityId });
  if (error) throw error;
  const poByComponent = new Map((pos ?? []).map((row) => [row.component_id, row]));
  const withPo = withWinner.filter((c) => poByComponent.has(c.id));
  if (withPo.length === 0) return;

  // The winner's Odoo id is not on the Canvass chip; the supplier row has it (not money).
  const { data: offers, error: offersError } = await supabase
    .from("request_canvass_suppliers")
    .select("id, odoo_supplier_id")
    .in("id", withPo.map((c) => c.canvass.winner.id));
  if (offersError) throw offersError;
  const odooIds = new Map((offers ?? []).map((o) => [o.id, o.odoo_supplier_id ?? null]));

  for (const component of withPo) {
    const po = poByComponent.get(component.id);
    const winner = component.canvass.winner;
    const mismatch = supplierMismatch(
      { supplierName: winner.supplierName, odooSupplierId: odooIds.get(winner.id) },
      { id: po.supplier_id, name: po.supplier_name },
    );
    component.supplierMismatch = mismatch ? { po: po.po_number, ...mismatch } : null;
  }
}

/**
 * Adds what each Component's purchase came to (#283).
 *
 * Every tier: `purchases` = `{ poNumbers, ipas, requests, orderedQuantity, orderedShort }`; `requests` are
 * `{ itemId, requestId, name, poNumber, status, pickedLineIds }`. `poNumbers`
 * are its Requested Items' PO numbers and the typed P.O./RFQ No., de-duplicated; `ipas` is, per PO
 * number, `{ poNumber, ipasId, number, state }` (null fields where no IPAS exists); `orderedShort` is
 * `{ ordered, of }` when the Ordered and Received items don't add up to the Component's quantity
 * ("ordered 3 of 5"), else null. No money.
 *
 * The money tier only: `landed_cost` = `{ total, unit, mark, blankReason }` on each Component, and
 * `totals.landedCost` on each Tender Line and on the matrix (costingMath.landedCostRollup). For any
 * other tier the `landed_cost` key is absent. Landed Cost feeds nothing else: markup, the summary,
 * Revenue and "Costing settled" were worked out before it arrives and never read it. The one
 * exception is the Closed Book's `revenueComparison` (#605), Planned beside Actual Revenue, worked here
 * because Actual needs the Landed Costs; `summary` itself is never changed by it.
 */
async function withPurchases(shaped, opportunityId) {
  if (!shaped || !opportunityId) return shaped;
  const components = shaped.tenderLines.flatMap((line) => line.components);
  const money = tierReadsLandedCost(shaped.tier);
  // Actual Revenue (#605) is the Closed Book's: it also needs to know whether any IPAS of the SOR is short.
  const actual = tierReadsSummary(shaped.tier) && Boolean(shaped.summary);
  const [purchases, landed, ipases] = await Promise.all([
    supabase.rpc("costing_component_purchases", { p_opportunity_id: opportunityId }),
    money ? supabase.rpc("costing_landed_costs", { p_opportunity_id: opportunityId }) : Promise.resolve({ data: null }),
    actual ? supabase.rpc("ipas_summaries_for_sor", { p_opportunity_id: opportunityId }) : Promise.resolve({ data: null }),
  ]);
  if (purchases.error) throw purchases.error;
  if (landed.error) throw landed.error;
  if (ipases.error) throw ipases.error;

  const purchasesBy = new Map((purchases.data ?? []).map((row) => [row.component_id, row]));
  const landedBy = new Map((landed.data ?? []).map((row) => [row.component_id, row]));
  for (const component of components) {
    component.purchases = shapePurchases(purchasesBy.get(component.id), component);
    if (money) component.landed_cost = shapeLandedCost(landedBy.get(component.id));
  }
  // A tier that reads no Landed Cost gets no key for it, not a null.
  for (const line of shaped.tenderLines) {
    const { landedCost: _none, ...totals } = line.totals;
    line.totals = money ? { ...totals, landedCost: landedCostRollup(line.components) } : totals;
  }
  const { landedCost: _none, ...totals } = shaped.totals;
  shaped.totals = money ? { ...totals, landedCost: matrixTotals(shaped.tenderLines, shaped.abc, shaped.offer).landedCost } : totals;
  // Planned Revenue is `summary.revenue`, untouched; Actual sits beside it, never inside it.
  if (actual) {
    const inputs = revenueInputs(shaped, { ipasShort: (ipases.data ?? []).some(ipasShortOfLcOdooDone) });
    // Under a Go, Planned works from the estimate as it stood at the Go (#704); the Actual cost still comes from the real Landed Cost.
    const stamped = shaped.locked ? shaped.bidDecision?.plannedCostTotal : null;
    if (stamped !== null && stamped !== undefined) inputs.finalAcquireTotal = stamped;
    shaped.revenueComparison = revenueComparison(inputs, shaped.rates);
  }
  return shaped;
}

/** An open IPAS (from `ipas_summaries_for_sor`) that has not reached LC Odoo Done. Filed and cancelled ones never hold Actual back. */
const ipasShortOfLcOdooDone = (row) => row.state === "open" && !["lc_odoo_done", "costs_complete", "checked"].includes(row.computation_status);


function shapePurchases(row, component) {
  const requests = (row?.requests ?? []).map((r) => ({
    itemId: r.item_id,
    requestId: r.request_id ?? null,
    name: r.name ?? "",
    poNumber: r.po_number ?? null,
    status: r.status,
    pickedLineIds: r.odoo_po_line_ids ?? [],
  }));
  const ipas = (row?.ipas ?? []).map((i) => ({ poNumber: i.po_number, ipasId: i.ipas_id ?? null, number: i.number ?? null, state: i.state ?? null }));
  const ordered = numberOrNull(row?.ordered_quantity) ?? 0;
  const of = numberOrNull(component.quantity);
  return {
    poNumbers: ipas.map((i) => i.poNumber),
    ipas,
    requests,
    orderedQuantity: ordered,
    orderedShort: ordered > 0 && of !== null && ordered !== of ? { ordered, of } : null,
  };
}

function shapeLandedCost(row) {
  if (!row) return { total: null, unit: null, mark: null, blankReason: "not_ordered" };
  return {
    total: numberOrNull(row.total_php),
    unit: numberOrNull(row.unit_php),
    mark: row.mark ?? null,
    blankReason: row.blank_reason ?? null,
  };
}

/**
 * The round costs somebody already said are right (#1992), for `utils/guessMark`. Read by the tiers that
 * are sent costs; the database sends each only to those who are sent its figure.
 */
async function withGuessOks(shaped) {
  if (!shaped || !tierReadsCost(shaped.tier, "acquire_unit")) return shaped;
  const { data, error } = await supabase.from("costing_guess_oks").select("table_name, row_id, column_name").eq("matrix_id", shaped.matrixId);
  if (error) throw error;
  shaped.guessOks = data ?? [];
  return shaped;
}

/** The private bucket a suggestion's file sits in (#1993). */
export const SUGGESTION_FILES_BUCKET = "costing-suggestion-files";

/**
 * The open suggested numbers (#1993), newest first, for `utils/suggestNumber`. The database sends each only
 * to those who are sent its figure; a Stage Participant is sent none.
 */
async function withSuggestions(shaped) {
  if (!shaped || shaped.tier === COSTING_TIER.PARTICIPANT) return shaped;
  const { data, error } = await supabase
    .from("costing_suggestions")
    .select("id, table_name, row_id, column_name, amount, was, reason, file_path, file_name, suggested_by, suggested_at")
    .eq("matrix_id", shaped.matrixId)
    .eq("state", "open")
    .order("suggested_at", { ascending: false });
  if (error) throw error;
  shaped.suggestions = data ?? [];
  return shaped;
}

/** Requested Items grouped by the Component they name: a Map of component id -> items, oldest first. */
export function requestsByComponent(requests) {
  return groupBy(requests, "component_id");
}

/** The rates row as the screen uses it: camelCase numbers (PostgREST may send numeric columns as text). */
function shapeSettings(row) {
  if (!row) return null;
  return {
    vatDivisor: Number(row.vat_divisor),
    taxRate: Number(row.tax_rate),
    retentionRate: Number(row.retention_rate),
    itrRate: Number(row.itr_rate),
    itrAllowance: Number(row.itr_allowance),
    goLinePercent: Number(row.go_line_percent ?? 20),
    finalVatRate: Number(row.final_vat_rate ?? 0.12),
    hiddenLines: Array.isArray(row.summary_hidden_lines) ? row.summary_hidden_lines : ["finalVat"],
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
  };
}

const SIGNER_LISTS = Object.values(COSTING_SIGNER_LIST);

export const costingMatrixService = {
  /** The caller's read tier on the SOR (`closed_book`, `cost`, `price`, `participant`), or null. */
  async tier(opportunityId) {
    if (!opportunityId) return null;
    const { data, error } = await supabase.rpc("costing_tier", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data ?? null;
  },

  /**
   * The SOR's header fields for the Costing Desk (#836): `{ id, sor_code, client_name, project_title, sales_reference, deal_owner_id }`,
   * or null when the caller has no tier on the matrix.
   */
  async getHeader(opportunityId) {
    if (!opportunityId) return null;
    const { data, error } = await supabase.rpc("costing_matrix_header", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data ?? null;
  },

  /**
   * The SOR's Costing Matrix as the caller's tier may read it, or null when the
   * caller has no tier or the SOR has no matrix yet. See `shapeMatrix`.
   */
  async get(opportunityId) {
    if (!opportunityId) return null;
    // The rates are only needed for the summary (the Closed Book tier), but the tier is not known until
    // the read returns, so start them beside it instead of after it. A failure only counts when used.
    const settingsRead = costingMatrixService.getSettings();
    settingsRead.catch(() => {});
    const { data, error } = await supabase.rpc("costing_matrix_read", { p_opportunity_id: opportunityId });
    if (error) throw error;
    const settings = data && tierReadsSummary(data.tier) ? await settingsRead : null;
    const shaped = shapeMatrix(data, settings);
    // #880: only the Bid Decision's deciders need to know whether a Go on a loss is theirs to take.
    const lossRight = shaped && tierReadsBidDecision(shaped.tier) ? costingMatrixService.canDecideLoss() : Promise.resolve(false);
    // Canvass and purchases touch different fields of the matrix, so they read side by side.
    const [canLoss] = await Promise.all([lossRight, withCanvass(shaped, opportunityId), withPurchases(shaped, opportunityId), withGuessOks(shaped), withSuggestions(shaped)]);
    if (shaped) shaped.canDecideLoss = Boolean(canLoss);
    return shaped;
  },

  /** The default add-on percents for the estimated landed cost (#702): `{ import, local }`, 0 when unset. */
  async getLandedDefaults() {
    const { data, error } = await supabase.from("costing_landed_defaults").select("import_addon_percent, local_addon_percent").maybeSingle();
    if (error) throw error;
    return { import: numberOrNull(data?.import_addon_percent) ?? 0, local: numberOrNull(data?.local_addon_percent) ?? 0 };
  },

  /** Sets the defaults, `{ import, local }` in percent (0 or more). Purchasing access or a Super Admin. */
  async setLandedDefaults({ import: importPercent, local }) {
    const { error } = await supabase
      .from("costing_landed_defaults")
      .upsert({ id: true, import_addon_percent: Number(importPercent), local_addon_percent: Number(local) }, { onConflict: "id" });
    if (error) fail(error);
    return costingMatrixService.getLandedDefaults();
  },

  /**
   * Sets how the evaluation's ABC is typed (#960, the Sales band): `mode` is "by_line" or "total_only",
   * `total` the typed ABC total (blank clears it). Per-line ABC values are never touched.
   */
  async setAbc(matrixId, { mode, total } = {}) {
    const columns = {};
    if (mode !== undefined) {
      if (!Object.values(ABC_MODE).includes(mode)) throw new CostingRuleError("The ABC is typed by line or as a total.", "23514");
      columns.abc_mode = mode;
    }
    if (total !== undefined) columns.abc_total = blankToNull(total);
    if (Object.keys(columns).length === 0) return;
    const { data, error } = await supabase.from("costing_matrices").update(columns).eq("id", matrixId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("The ABC could not be changed.");
  },

  /**
   * Sets how the evaluation's Final Offer is typed (the Sales band), the twin of setAbc: `mode` is "by_line" or
   * "total_only" (one offer for the whole bid, as the sheet types it), `total` the typed offer total (blank clears
   * it). Per-line offers are never touched. A Go locks it, as it locks every price.
   */
  async setOffer(matrixId, { mode, total } = {}) {
    const columns = {};
    if (mode !== undefined) {
      if (!Object.values(ABC_MODE).includes(mode)) throw new CostingRuleError("The Final Offer is typed by line or as a total.", "23514");
      columns.offer_mode = mode;
    }
    if (total !== undefined) columns.offer_total = blankToNull(total);
    if (Object.keys(columns).length === 0) return;
    const { data, error } = await supabase.from("costing_matrices").update(columns).eq("id", matrixId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("The Final Offer could not be changed.");
  },

  /** Types the matrix's Import add-on percent (Purchasing). Null clears it back to blank. */
  async setImportAddon(matrixId, percent) {
    const { data, error } = await supabase
      .from("costing_matrices")
      .update({ import_addon_percent: blankToNull(percent) })
      .eq("id", matrixId)
      .select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("The add-on could not be changed.");
  },

  /**
   * The summary's rates: `{ vatDivisor, taxRate, retentionRate, itrRate, itrAllowance, updatedAt,
   * updatedBy }`, or null when the row cannot be read. Any signed-in employee may read them.
   */
  async getSettings() {
    const { data, error } = await supabase.from("costing_settings").select("*").eq("id", 1).maybeSingle();
    if (error) throw error;
    return shapeSettings(data);
  },

  /**
   * Changes the rates: any of `vatDivisor`, `taxRate`, `retentionRate`, `itrRate`, `itrAllowance`.
   * Finance access or a Super Admin; the database refuses anyone else, and so does this method (it
   * reports it in words rather than leaving a save that silently did nothing). Returns the new rates.
   */
  async setSettings(fields) {
    const columns = {};
    if ("vatDivisor" in fields) columns.vat_divisor = fields.vatDivisor;
    if ("taxRate" in fields) columns.tax_rate = fields.taxRate;
    if ("retentionRate" in fields) columns.retention_rate = fields.retentionRate;
    if ("itrRate" in fields) columns.itr_rate = fields.itrRate;
    if ("itrAllowance" in fields) columns.itr_allowance = fields.itrAllowance;
    if ("goLinePercent" in fields) columns.go_line_percent = fields.goLinePercent;
    if ("finalVatRate" in fields) columns.final_vat_rate = fields.finalVatRate;
    if ("hiddenLines" in fields) columns.summary_hidden_lines = fields.hiddenLines;
    if (Object.keys(columns).length === 0) return costingMatrixService.getSettings();
    const { data, error } = await supabase.from("costing_settings").update(columns).eq("id", 1).select("*");
    if (error) throw error;
    if (!data?.length) throw new CostingRuleError("Only Finance access or a Super Admin can change the rates.", "42501");
    return shapeSettings(data[0]);
  },

  /**
   * The signer lists as `{ final_acquire: [{ id, employeeId }], evaluation: [...] }`, oldest first.
   * Anyone signed in reads who is on a list; only Super Admins change one.
   */
  async getSignerLists() {
    const { data, error } = await supabase
      .from("costing_signer_lists")
      .select("id, list_key, employee_id, created_at")
      .order("created_at", { ascending: true });
    if (error) throw error;
    const lists = Object.fromEntries(SIGNER_LISTS.map((key) => [key, []]));
    for (const row of data ?? []) {
      if (lists[row.list_key]) lists[row.list_key].push({ id: row.id, employeeId: row.employee_id });
    }
    return lists;
  },

  /**
   * Makes one signer list exactly the given employees: adds who is new, removes who is gone.
   * Super Admins only (the database refuses everyone else, and a refused removal is reported).
   * Returns the list as `getSignerLists` gives it.
   */
  async setSignerList(listKey, employeeIds = []) {
    if (!SIGNER_LISTS.includes(listKey)) throw new CostingRuleError("That is not a signer list.", "22023");
    const wanted = [...new Set((employeeIds ?? []).filter(Boolean))];
    const current = (await costingMatrixService.getSignerLists())[listKey];

    const toAdd = wanted.filter((id) => !current.some((m) => m.employeeId === id));
    if (toAdd.length > 0) {
      const { error } = await supabase.from("costing_signer_lists").insert(toAdd.map((employee_id) => ({ list_key: listKey, employee_id })));
      if (error) throw error;
    }
    const toRemove = current.filter((m) => !wanted.includes(m.employeeId));
    if (toRemove.length > 0) {
      const { data, error } = await supabase
        .from("costing_signer_lists")
        .delete()
        .in("id", toRemove.map((m) => m.id))
        .select("id");
      if (error) throw error;
      if ((data?.length ?? 0) !== toRemove.length) throw new CostingRuleError("Only a Super Admin can change a signer list.", "42501");
    }
    return (await costingMatrixService.getSignerLists())[listKey];
  },

  /**
   * Types Marketing and OPEX on the summary: `{ marketing, opex }` (null clears). Finance access or
   * the Final Acquire list. Written through `costing_set_money`: the caller usually cannot select
   * the money row.
   */
  async updateMatrixMoney(matrixId, fields) {
    const patch = {};
    if ("marketing" in fields) patch.marketing = blankToNull(fields.marketing);
    await writeMoney("costing_matrix_money", matrixId, patch);
  },

  /**
   * The Requested Items that name a Component of the SOR's matrix (#273), as `{ id, component_id,
   * status, request_id }` and nothing more, for every tier that can read the matrix. Empty when the
   * caller has no tier or the SOR has no matrix. Group them with `requestsByComponent`.
   */
  async componentRequests(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase.rpc("costing_component_requests", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data ?? [];
  },

  /**
   * Adds a Tender Line at the end, typed: `{ tenderSpecification, unit, quantity,
   * abcUnit, finalOfferUnit }`. Returns the new line's id. Sales band.
   */
  async addTenderLine(matrixId, fields = {}, actorId = null) {
    const id = await insertLine(matrixId, {
      source: "typed",
      tender_specification: fields.tenderSpecification ?? "",
      unit: blankToNull(fields.unit),
      quantity: fields.quantity ?? 1,
      created_by: actorId,
    });
    await writePrices(id, fields);
    return id;
  },

  /**
   * Adds a Tender Line picked from an SOR line `{ id, product_name, quantity,
   * unit, odoo_product_id }`. It keeps its own copy (name, quantity, unit) so a
   * later save of the SOR cannot rewrite what is being costed; `get` reports what
   * the SOR line says now. Returns the new line's id.
   */
  async addTenderLineFromSorLine(matrixId, sorLine, fields = {}, actorId = null) {
    const quantity = Number(sorLine.quantity);
    const id = await insertLine(matrixId, {
      source: "sor_line",
      sor_item_id: sorLine.id ?? null,
      odoo_product_id: sorLine.odoo_product_id ?? null,
      tender_specification: sorLine.product_name ?? "",
      unit: blankToNull(sorLine.unit),
      quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
      sor_line_snapshot: { name: sorLine.product_name, quantity: Number.isFinite(quantity) ? quantity : null, unit: blankToNull(sorLine.unit) },
      created_by: actorId,
    });
    await writePrices(id, fields);
    return id;
  },

  /**
   * Fills the matrix from the SOR's products (Costing Desk): every product not yet in the matrix
   * becomes a Tender Line with one Component, the product itself. Re-runnable; resolves to
   * `{ added, leftOut: [{ id, name }] }`: how many lines it added, and the S0 lines it left out because
   * a Go locks the sheet (a new row is a change). Sales or Purchasing.
   */
  async fillFromSor(opportunityId) {
    const { data, error } = await supabase.rpc("costing_fill_from_sor", { p_opportunity_id: opportunityId });
    if (error) fail(error);
    return { added: Number(data?.added ?? 0), leftOut: (data?.left_out ?? []).map((r) => ({ id: r.id, name: r.name })) };
  },

  /**
   * Typed lines whose name is similar to an S0 line that is not on a Tender Line yet, for Sales to
   * confirm after a refresh. Nothing is linked by name. Resolves to
   * `[{ sorItemId, sorItemName, tenderLineId, tenderLineName, score }]`.
   */
  async s0LinkSuggestions(opportunityId) {
    const { data, error } = await supabase.rpc("costing_s0_link_suggestions", { p_opportunity_id: opportunityId });
    if (error) fail(error);
    return (data ?? []).map((r) => ({
      sorItemId: r.sor_item_id,
      sorItemName: r.sor_item_name,
      tenderLineId: r.tender_line_id,
      tenderLineName: r.tender_line_name,
      score: Number(r.score),
    }));
  },

  /** Sales confirms a suggestion: the typed line becomes that S0 line and keeps its work. Allowed under a Go. */
  async linkToS0Line(tenderLineId, sorItemId) {
    const { error } = await supabase.rpc("costing_link_to_s0_line", { p_tender_line_id: tenderLineId, p_sor_item_id: sorItemId });
    if (error) fail(error);
  },

  /**
   * Pulls the Odoo SRP (list price) and fills blank Acquires from each product in Odoo. The server reads
   * Odoo and writes; nothing typed is overwritten. Resolves to `{ success, filled, unpriced, message }`;
   * `success: false` means Odoo could not be asked, not that there is no cost.
   */
  async fillOdooCosts(opportunityId) {
    const { data, error } = await supabase.functions.invoke("odoo-costing-costs", { body: { opportunityId } });
    if (error) return { success: false, message: error.message || "Odoo could not be asked for the costs." };
    return data ?? { success: false, message: "Odoo could not be asked for the costs." };
  },

  /**
   * Changes a Tender Line: any of `tenderSpecification`, `unit`, `quantity`
   * (the line itself) and `abcUnit`, `finalOfferUnit` (its prices; null clears).
   */
  async updateTenderLine(lineId, fields) {
    const columns = lineColumns(fields);
    if (Object.keys(columns).length > 0) {
      const { data, error } = await supabase.from("costing_tender_lines").update(columns).eq("id", lineId).select("id");
      if (error) fail(error);
      if (!data?.length) throw new Error("That Tender Line could not be changed.");
    }
    await writePrices(lineId, fields);
  },

  /** Removes a Tender Line and the prices it carries. Sales band. Refused once it has a Canvass or a P0. */
  async removeTenderLine(lineId) {
    const { data, error } = await supabase.from("costing_tender_lines").delete().eq("id", lineId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("That Tender Line could not be removed.");
  },

  /** Puts the Tender Lines in the given order; `orderedIds` must name every line. */
  async reorder(matrixId, orderedIds) {
    const { error } = await supabase.rpc("costing_reorder_tender_lines", { p_matrix_id: matrixId, p_ids: orderedIds });
    if (error) fail(error);
  },

  /**
   * Adds a Component at the end of a Tender Line. Fields: `name`, `offerSpecification`, `brand`,
   * `status` (`source_out` | `stockable`), `availability` (`available` | `for_order`), `source`
   * (`local` | `import`), `poRfqNo`, `isBundle`, `quantity`, `unit`, `odooProductId`, and the costs
   * `acquireUnit`, `odooUnit`, `finalAcquireUnit`, `markupFactor`. Sales or Purchasing adds; each
   * column is then held to its own band. Returns the new Component's id.
   */
  async addComponent(tenderLineId, fields = {}) {
    const { data: last, error: lastError } = await supabase
      .from("costing_components")
      .select("position")
      .eq("tender_line_id", tenderLineId)
      .order("position", { ascending: false })
      .limit(1);
    if (lastError) throw lastError;
    const position = (last?.[0]?.position ?? 0) + 1;

    const { data, error } = await supabase
      .from("costing_components")
      .insert({ tender_line_id: tenderLineId, position, name: "", quantity: 1, ...componentColumns(fields) })
      .select("id")
      .single();
    if (error) fail(error);
    await writeMoney("costing_component_costs", data.id, costColumns(fields));
    return data.id;
  },

  /** Changes a Component: any field `addComponent` takes. A cost field set to null clears it. */
  async updateComponent(componentId, fields) {
    const columns = componentColumns(fields);
    if (Object.keys(columns).length > 0) {
      const { data, error } = await supabase.from("costing_components").update(columns).eq("id", componentId).select("id");
      if (error) fail(error);
      if (!data?.length) throw new Error("That Component could not be changed.");
    }
    await writeMoney("costing_component_costs", componentId, costColumns(fields));
  },

  /** Removes a Component with its costs and, for a bundle, its Inclusions. The change stays in the history. */
  async removeComponent(componentId) {
    const { data, error } = await supabase.from("costing_components").delete().eq("id", componentId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("That Component could not be removed.");
  },

  /**
   * Adds an Inclusion under a bundle Component, at the end of its list: `{ heading, description,
   * quantity, unit }`. The database refuses a Component that is not a bundle. Returns the id.
   */
  async addInclusion(componentId, fields = {}) {
    const { data: last, error: lastError } = await supabase
      .from("costing_inclusions")
      .select("position")
      .eq("component_id", componentId)
      .order("position", { ascending: false })
      .limit(1);
    if (lastError) throw lastError;
    const position = (last?.[0]?.position ?? 0) + 1;

    const { data, error } = await supabase
      .from("costing_inclusions")
      .insert({ component_id: componentId, position, description: "", quantity: 1, ...inclusionColumns(fields) })
      .select("id")
      .single();
    if (error) fail(error);
    return data.id;
  },

  /** Changes an Inclusion: `heading`, `description`, `quantity`, `unit`, and `completeness` (Technical's). */
  async updateInclusion(inclusionId, fields) {
    const columns = inclusionColumns(fields);
    if (Object.keys(columns).length === 0) return;
    const { data, error } = await supabase.from("costing_inclusions").update(columns).eq("id", inclusionId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("That Inclusion could not be changed.");
  },

  /** Removes an Inclusion. Sales or Purchasing. */
  async removeInclusion(inclusionId) {
    const { data, error } = await supabase.from("costing_inclusions").delete().eq("id", inclusionId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("That Inclusion could not be removed.");
  },

  /**
   * Moves an Inclusion under another bundle Component of the same matrix, at the end of its list
   * (how an "Unplaced inclusions" row finds its bundle). A target that is not a bundle is refused.
   */
  async moveInclusion(inclusionId, componentId) {
    const { error } = await supabase.rpc("costing_move_inclusion", { p_inclusion_id: inclusionId, p_component_id: componentId });
    if (error) fail(error);
  },

  /**
   * Adds a cost-only row below the Tender Lines: `{ categoryKey, description, quantity }` and, optionally, its
   * costs (`acquireUnit`, `odooUnit`, ...). The cost guide category is required (#723); the database refuses a
   * new row without one. It starts at a x1.00 markup factor. Returns the new id.
   */
  async addCostRow(matrixId, fields = {}) {
    const { data, error } = await supabase.rpc("costing_add_cost_row", {
      p_matrix_id: matrixId,
      p_description: fields.description ?? "",
      p_quantity: fields.quantity ?? 1,
      p_category_key: fields.categoryKey ?? null,
    });
    if (error) fail(error);
    await writeMoney("costing_cost_rows", data, costColumns(fields));
    return data;
  },

  /** Changes a cost-only row: `description`, `quantity` and the costs. All through `costing_set_money` (it is a money table). */
  async updateCostRow(rowId, fields) {
    const patch = { ...costColumns(fields) };
    if ("description" in fields) patch.description = fields.description ?? "";
    if ("quantity" in fields) patch.quantity = fields.quantity;
    if ("categoryKey" in fields) patch.category_key = fields.categoryKey;
    await writeMoney("costing_cost_rows", rowId, patch);
  },

  /**
   * The cost guide's categories in order (#723): `{ key, label, lowPct, highPct }`. Any signed-in employee reads
   * them; only a Super Admin changes a range.
   */
  async listCostCategories() {
    const { data, error } = await supabase.from("costing_cost_categories").select("*").order("sort", { ascending: true });
    if (error) fail(error);
    return (data ?? []).map(shapeCostCategory);
  },

  /** Changes a category's range: `{ key, lowPct, highPct }`. Super Admin only; the database refuses anyone else. Returns the saved category. */
  async saveCostCategory({ key, lowPct, highPct }) {
    const low = Number(lowPct);
    const high = Number(highPct);
    if (lowPct === "" || lowPct === null || highPct === "" || highPct === null || !Number.isFinite(low) || !Number.isFinite(high)) {
      throw new CostingRuleError("Type a low and a high percentage.", "22023");
    }
    if (low < 0 || high > 100 || low > high) throw new CostingRuleError("The low % must be 0 or more, and no higher than the high %, which is at most 100.", "22023");
    const { data, error } = await supabase.from("costing_cost_categories").update({ low_pct: low, high_pct: high }).eq("key", key).select("*");
    if (error) fail(error);
    if (!data?.length) throw new CostingRuleError("Only a Super Admin can change the cost guide.", "42501");
    return shapeCostCategory(data[0]);
  },

  /**
   * The cost guide for an SOR's matrix (#723): each category's share of the Final Offer next to its range, or null when
   * the caller's tier does not read both the Final Offer and Final Acquire (the database decides). Shares are percent
   * numbers; `status` is 'below', 'within' or 'above' (null while the Final Offer is blank). A warning only.
   */
  async costGuide(opportunityId) {
    const { data, error } = await supabase.rpc("costing_cost_guide", { p_opportunity_id: opportunityId });
    if (error) fail(error);
    return shapeCostGuide(data);
  },

  /** Removes a cost-only row. Sales or Purchasing. */
  async removeCostRow(rowId) {
    const { error } = await supabase.rpc("costing_remove_cost_row", { p_row_id: rowId });
    if (error) fail(error);
  },

  /**
   * Names who answers for the matrix, or for one Component when `target` is `{ componentId }`:
   * `{ sales, purchasing, technical }` (an employee id, or null for the default). The Sales in-charge must be
   * on the Deal Team (written by Sales) and the Purchasing incharge must have Purchasing access
   * (written by Purchasing). The Technical in-charge (#908) must be in the Technical sub-department
   * and is set on the matrix only. It grants nothing and notifies nobody. The Compliance Officer (#1582) must be in
   * the Admin sub-department and is set on the matrix only; the person named is told once.
   */
  async setIncharge(target, { sales, purchasing, technical, complianceOfficer } = {}) {
    const columns = {};
    if (sales !== undefined) columns.sales_incharge_id = blankToNull(sales);
    if (purchasing !== undefined) columns.purchasing_incharge_id = blankToNull(purchasing);
    if (technical !== undefined) columns.technical_incharge_id = blankToNull(technical);
    if (complianceOfficer !== undefined) columns.compliance_officer_id = blankToNull(complianceOfficer);
    if (Object.keys(columns).length === 0) return;
    const table = target?.componentId ? "costing_components" : "costing_matrices";
    const id = target?.componentId ?? target?.matrixId;
    const { data, error } = await supabase.from(table).update(columns).eq("id", id).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("The in-charge could not be changed.");
  },

  /** Today's holders of the Compliance Officer Commission Position, as employee ids: the SOR's own, else the company's (#1595). */
  async getComplianceOfficerHolders(opportunityId) {
    const { data, error } = await supabase.rpc("costing_compliance_officer_holders", { p_opportunity_id: opportunityId });
    if (error) fail(error);
    return data ?? [];
  },

  /**
   * Sets the evaluation's default percent on the Odoo SRP (#962; starts at -20). Written by the decider list;
   * every line without its own percent and not typed over is worked again by the database.
   */
  async setFinalAcquirePercent(matrixId, percent) {
    const n = Number(percent);
    if (percent === null || percent === undefined || percent === "" || !Number.isFinite(n) || n <= FINAL_ACQUIRE_PERCENT_LOW || n > FINAL_ACQUIRE_PERCENT_HIGH) {
      throw new Error(`The percent must be a number above ${FINAL_ACQUIRE_PERCENT_LOW} and at most ${FINAL_ACQUIRE_PERCENT_HIGH}.`);
    }
    await writeMoney("costing_matrix_money", matrixId, { final_acquire_percent: n });
  },

  /**
   * Sets the matrix's default markup factor: `{ factor }` typed (a number above zero; null clears it) or
   * `{ presetId }` picked from a preset, which copies the preset's factor so a later edit of the preset
   * does not move this matrix. Written by the Final Acquire list. A row that has its own factor keeps it.
   */
  async setDefaultMarkup(matrixId, { factor, presetId } = {}) {
    let patch;
    if (presetId) {
      const { data, error } = await supabase.from("costing_markup_presets").select("id, factor, active").eq("id", presetId).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("That markup preset could not be found.");
      if (!data.active) throw new Error("That markup preset is switched off.");
      patch = { default_factor: Number(data.factor), default_preset_id: data.id };
    } else if (factor === null) {
      patch = { default_factor: null, default_preset_id: null };
    } else {
      const n = Number(factor);
      if (factor === undefined || factor === "" || !Number.isFinite(n) || n <= 0) throw new Error("The markup factor must be a number above zero.");
      patch = { default_factor: n, default_preset_id: null };
    }
    await writeMoney("costing_matrix_money", matrixId, patch);
  },

  /**
   * Does the caller decide a Go on a loss-making bid (#880)? A Super Admin or a member of the decider list.
   * The database checks it again on the Go; a failed read counts as no, so the Go stays off on the screen.
   */
  async canDecideLoss() {
    const { data, error } = await supabase.rpc("costing_can_decide_loss");
    if (error) return false;
    return Boolean(data);
  },

  /** Does the caller edit the markup presets and the factor? Super Admins and the Final Acquire list. */
  async canManageMarkup() {
    const { data, error } = await supabase.rpc("costing_can_manage_markup");
    if (error) throw error;
    return Boolean(data);
  },

  /**
   * The markup presets in their order: `{ id, label, factor, sort, active }`. A preset that is switched off
   * stays on the list (`includeInactive`) so it can be switched on again. The database serves them to Super
   * Admins and the Final Acquire list only; anyone else gets an empty list.
   */
  async listPresets({ includeInactive = true } = {}) {
    let query = supabase.from("costing_markup_presets").select("*").order("sort", { ascending: true }).order("label", { ascending: true });
    if (!includeInactive) query = query.eq("active", true);
    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  },

  /**
   * Adds a preset (no `id`) or changes one: `{ id, label, factor, sort, active }`. A preset is switched off with
   * `active: false`, never deleted. Returns the saved row.
   */
  async savePreset({ id = null, label, factor, sort, active } = {}) {
    const columns = {};
    if (label !== undefined) {
      const trimmed = String(label ?? "").trim();
      if (!trimmed) throw new Error("A markup preset needs a name.");
      columns.label = trimmed;
    } else if (!id) {
      throw new Error("A markup preset needs a name.");
    }
    if (factor !== undefined) {
      const n = Number(factor);
      if (factor === null || factor === "" || !Number.isFinite(n) || n <= 0) throw new Error("The markup factor must be a number above zero.");
      columns.factor = n;
    } else if (!id) {
      throw new Error("A markup preset needs a factor.");
    }
    if (sort !== undefined) columns.sort = sort;
    if (active !== undefined) columns.active = Boolean(active);

    if (id) {
      const { data, error } = await supabase.from("costing_markup_presets").update(columns).eq("id", id).select("*");
      if (error) throw presetError(error);
      if (!data?.length) throw new Error("That markup preset could not be changed.");
      return data[0];
    }
    if (columns.sort === undefined) {
      const { data: last, error: lastError } = await supabase.from("costing_markup_presets").select("sort").order("sort", { ascending: false }).limit(1);
      if (lastError) throw lastError;
      columns.sort = (last?.[0]?.sort ?? 0) + 1;
    }
    const { data, error } = await supabase.from("costing_markup_presets").insert(columns).select("*").single();
    if (error) throw presetError(error);
    return data;
  },

  /**
   * Records Technical's verdict on a Component (#271): `{ verdict, note, alternative }`. `verdict` is
   * `"complies"`, `"deviates"` or null (not evaluated); a field left out is left as it is, and
   * `note` or `alternative` set to null or "" clears it. A deviation needs a note: the database
   * refuses one without it (a `CostingRuleError`), and so does this when the note is passed blank.
   * Written by the Technical band (Purchasing access, or a member of the SOR's evaluation group
   * task); anyone else gets a `CostingBandError`. It never touches a figure: a gap is recorded and
   * blocks nothing. Changing the verdict or the note clears "Evaluation approved".
   */
  async setCompliance(componentId, { verdict, note, alternative } = {}) {
    const columns = {};
    if (verdict !== undefined) {
      if (verdict !== null && !COMPLIANCE_VERDICTS.includes(verdict)) {
        throw new CostingRuleError("A verdict is Complies, Deviates or not evaluated.", "23514");
      }
      columns.compliance = verdict;
    }
    if (note !== undefined) columns.compliance_note = blankText(note);
    if (alternative !== undefined) columns.recommended_alternative = blankText(alternative);
    if (columns.compliance === "deviates" && "compliance_note" in columns && columns.compliance_note === null) {
      throw new CostingRuleError("A deviation needs a note.", "23514");
    }
    if (Object.keys(columns).length === 0) return;
    const { data, error } = await supabase.from("costing_components").update(columns).eq("id", componentId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("That Component could not be changed.");
  },

  /**
   * Answers a product's Compliance Requirements (#1582): `{ answer, kindIds, note }`. `answer` is `"none"` (None needed),
   * `"kinds"` (with one or more `kindIds`) or null (back to not answered). Only the named Compliance Officer or a Super
   * Admin may; the database refuses anyone else (a `CostingRuleError`). Never clears "Evaluation approved".
   */
  async setComplianceRequirements(componentId, { answer = null, kindIds = [], note = "" } = {}) {
    if (answer !== null && !Object.values(COMPLIANCE_REQUIREMENTS_ANSWER).includes(answer)) {
      throw new CostingRuleError("The answer is None needed, or one or more kinds.", "22023");
    }
    const needsKinds = answer === COMPLIANCE_REQUIREMENTS_ANSWER.KINDS;
    const kinds = needsKinds ? [...new Set((kindIds ?? []).filter(Boolean))] : [];
    if (needsKinds && kinds.length === 0) throw new CostingRuleError("Pick at least one kind.", "22023");
    const text = blankText(note);
    if (text && text.length > COMPLIANCE_NOTE_MAX) throw new CostingRuleError("The note is up to 500 characters.", "22023");
    const { data, error } = await supabase.rpc("costing_set_compliance_requirements", {
      p_component_id: componentId,
      p_answer: answer,
      p_kind_ids: kinds,
      p_note: text,
    });
    if (error) fail(error);
    return data;
  },

  /** Attaches a certificate file to a product's Compliance Requirements: `{ url, fileName }`, the link from the upload (#1582). */
  addRequirementFile: (componentId, file) => attachFile("costing_add_requirement_file", componentId, file),

  /** Removes one certificate file of a product's Compliance Requirements; its other files stay (#1582). */
  removeRequirementFile: (componentId, fileId) => detachFile("costing_remove_requirement_file", componentId, fileId),

  /**
   * Purchasing's answer for a product that needs kinds (#1589): `{ answer, note }`. `answer` is `"checking"`, `"has"`
   * (Supplier has it), `"lacks"` (Supplier doesn't have it) or null (not answered). Only the Purchasing side or a Super
   * Admin may, and only on a product whose Compliance Requirements are kinds; the database refuses the rest.
   */
  async setSupplierAnswer(componentId, { answer = null, note = "" } = {}) {
    if (answer !== null && !Object.values(SUPPLIER_ANSWER).includes(answer)) {
      throw new CostingRuleError("The answer is Checking, Supplier has it or Supplier doesn't have it.", "22023");
    }
    const text = blankText(note);
    if (text && text.length > COMPLIANCE_NOTE_MAX) throw new CostingRuleError("The note is up to 500 characters.", "22023");
    const { data, error } = await supabase.rpc("costing_set_supplier_answer", { p_component_id: componentId, p_answer: answer, p_note: text });
    if (error) fail(error);
    return data;
  },

  /** Attaches the supplier's certificate to Purchasing's answer: `{ url, fileName }`, the link from the upload (#1589). */
  addSupplierFile: (componentId, file) => attachFile("costing_add_supplier_file", componentId, file),

  /** Removes one supplier certificate file of Purchasing's answer; its other files stay (#1589). */
  removeSupplierFile: (componentId, fileId) => detachFile("costing_remove_supplier_file", componentId, fileId),

  /** The Compliance kinds for the picker, `[{ id, label, active }]` in list order; a retired kind has `active: false` (#1582). */
  async complianceKinds() {
    const { data, error } = await supabase.rpc("costing_compliance_kinds");
    if (error) throw error;
    return (data ?? []).map((kind) => ({ id: kind.id, label: kind.label, active: kind.active !== false }));
  },

  /**
   * Gives many products the same verdict at once (#932): `setComplianceMany(ids, { verdict, note })`. `verdict` is
   * `"complies"`, `"deviates"` or null (not judged). Deviates needs one remark, which is written to every product; the
   * Complies clears the remark and alternative of a product that was Deviates; Not judged leaves them alone. Only the Technical in-charge may; the database refuses anyone else.
   */
  async setComplianceMany(componentIds, { verdict, note } = {}) {
    const ids = [...new Set(componentIds ?? [])];
    if (ids.length === 0) return;
    if (verdict !== null && !COMPLIANCE_VERDICTS.includes(verdict)) {
      throw new CostingRuleError("A verdict is Complies, Deviates or not judged.", "23514");
    }
    const columns = { compliance: verdict };
    if (verdict === "deviates") {
      const remark = blankText(note);
      if (remark === null) throw new CostingRuleError("A deviation needs a remark.", "23514");
      columns.compliance_note = remark;
    }
    if (verdict === "complies") {
      // A product that was Deviates loses its deviation remark and recommended alternative, so a print cannot read
      // "Complies" beside a deviation (#1035). Done first, in the same write that flips the verdict.
      const cleared = await supabase
        .from("costing_components")
        .update({ compliance: "complies", compliance_note: null, recommended_alternative: null })
        .in("id", ids)
        .eq("compliance", "deviates")
        .select("id");
      if (cleared.error) fail(cleared.error);
    }
    const { data, error } = await supabase.from("costing_components").update(columns).in("id", ids).select("id");
    if (error) fail(error);
    if (data?.length !== ids.length) throw new Error("Some of those products could not be changed.");
  },

  /**
   * Gives the S0 Evaluation's one Technical verdict (#908, #909): `{ verdict, note }`. `verdict` is
   * `"complies"`, `"deviates"` or null (not judged); a field left out stays as it is, and `note` set to
   * null or "" clears it. A deviation needs a note, so one passed blank is refused here and by the
   * database. Only the named Technical in-charge may write it (the database refuses anyone else with
   * a rule error). Changing the verdict or its note clears "Evaluation approved".
   */
  async setTechnicalVerdict(matrixId, { verdict, note } = {}) {
    const columns = {};
    if (verdict !== undefined) {
      if (verdict !== null && !COMPLIANCE_VERDICTS.includes(verdict)) {
        throw new CostingRuleError("A verdict is Complies, Deviates or not judged.", "23514");
      }
      columns.compliance = verdict;
    }
    if (note !== undefined) columns.compliance_note = blankText(note);
    if (columns.compliance === "deviates" && "compliance_note" in columns && columns.compliance_note === null) {
      throw new CostingRuleError("A deviation needs a note.", "23514");
    }
    if (Object.keys(columns).length === 0) return;
    const { data, error } = await supabase.from("costing_matrices").update(columns).eq("id", matrixId).select("id");
    if (error) fail(error);
    if (!data?.length) throw new Error("The Technical verdict could not be given.");
  },

  /**
   * Signs the Evaluation off (ADR 0013: the database checks and writes together). The only sign-off
   * left is `"evaluation_approved"` (the evaluation list, every Component with a verdict, #271); the
   * database refuses any other role (#722: Prepared, Costed and Final approved are retired and only
   * remain as history on old deals) and says why. `declineSignature` signs without applying the
   * stored signature, so the print shows the name only. Returns the new sign-off row.
   */
  async sign(matrixId, role = "evaluation_approved", { declineSignature = false } = {}) {
    const { data, error } = await supabase.rpc("costing_sign", { p_matrix_id: matrixId, p_role: role, p_decline_signature: Boolean(declineSignature) });
    if (error) fail(error);
    return data?.signoff ?? null;
  },

  /**
   * "It's right" on a round cost (#1992): `mark` is one from `utils/guessMark`, `source` is optional. The
   * database checks that the caller may change the figure and that it is still the one they saw.
   */
  async confirmGuess({ table, rowId, column, amount }, source = "") {
    const { error } = await supabase.rpc("costing_confirm_guess", {
      p_table: table,
      p_row: rowId,
      p_column: column,
      p_seen: amount,
      p_source: blankText(source),
    });
    if (error) fail(error);
  },

  /**
   * "Suggest" on a figure the caller may see and not change (#1993). `figure` is `{ table, rowId, column }`;
   * `file` is optional and goes to the private bucket under the caller's own folder. Changes nothing.
   */
  async suggestNumber({ table, rowId, column }, { amount, reason, file = null } = {}, employeeId = null) {
    if (blankText(reason) === null) throw new CostingRuleError("Write why.", "22023");
    const stored = file ? await privateFileService.upload(SUGGESTION_FILES_BUCKET, employeeId, file) : null;
    const { error } = await supabase.rpc("costing_suggest", {
      p_table: table,
      p_row: rowId,
      p_column: column,
      p_amount: Number(amount),
      p_reason: reason,
      p_file_path: stored?.path ?? null,
      p_file_name: stored?.name ?? null,
    });
    if (error) fail(error);
  },

  /** "Use it": writes the suggested number as the caller's own change. `seen` is the figure they saw. */
  async useSuggestion(id, seen) {
    const { error } = await supabase.rpc("costing_suggestion_use", { p_id: id, p_seen: seen });
    if (error) fail(error);
  },

  /** "Keep mine": the figure stays; whoever suggested is told. */
  async keepSuggestion(id) {
    const { error } = await supabase.rpc("costing_suggestion_keep", { p_id: id });
    if (error) fail(error);
  },

  /** A short-lived link to a suggestion's file, or null when the caller may not open it. */
  async suggestionFileUrl({ file_path: path, file_name: name }) {
    const [file] = await privateFileService.withUrls([{ bucket: SUGGESTION_FILES_BUCKET, path, name }]);
    return file?.url ?? null;
  },

  /**
   * The matrix's history for the caller's tier, newest first: `{ id, at,
   * actor_id, kind, detail }`. Filters: `{ table, rowId, limit }`.
   */
  async history(opportunityId, { table = null, rowId = null, limit = 100 } = {}) {
    const { data, error } = await supabase.rpc("costing_history", {
      p_opportunity_id: opportunityId,
      p_table: table,
      p_row: rowId,
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },

  /**
   * Takes the Bid Decision on a matrix (#320): `verdict` is "go", "no_go" or "revise" and `reason` is
   * written in the decider's own words. Only the Closed Book can: a Super Admin, the Final Acquire list,
   * Purchasing or the SOR's Deal Team (the database decides; there is no self-approval rule), and every Tender Line needs a Final Offer
   * first. A Go without the evaluation approved is refused, unless a Super Admin set that approval to warn and
   * the caller confirms with `goWithoutApproval` (#1514); the Go then records that it went without. The database stamps the Final Offer total and ABC total, replaces a live decision, tells the
   * Deal Team on No-go and Revise, and moves nothing on the SOR. Returns the new decision's id.
   */
  async decideBid(matrixId, { verdict, reason, goWithoutApproval = false } = {}) {
    if (!Object.values(BID_VERDICT).includes(verdict)) {
      throw new CostingRuleError("The verdict must be Go, No-go or Revise.", "23514");
    }
    const { data, error } = await supabase.rpc("costing_decide_bid", {
      p_matrix_id: matrixId,
      p_verdict: verdict,
      p_reason: reason ?? "",
      p_go_without_approval: Boolean(goWithoutApproval),
    });
    if (error) fail(error);
    return data;
  },

  /**
   * "Is there still time?" (#1990): `{ now, seen, can_type }`, or null for someone who doesn't read the Bid
   * Decision. `now` is today's count, `seen` what the live decision saw, kept that day. Counts and days only.
   */
  async stillTime(opportunityId) {
    const { data, error } = await supabase.rpc("costing_still_time", { p_opportunity_id: opportunityId });
    if (error) fail(error);
    return data ?? null;
  },

  /** Types a step's days for this bid, with why (#1990). `days` null goes back to what past orders say. */
  async typeStillTimeStep(matrixId, { step, days, reason } = {}) {
    const { error } = await supabase.rpc("costing_type_bid_time_step", { p_matrix_id: matrixId, p_step: step, p_days: days, p_reason: reason });
    if (error) fail(error);
  },

  /**
   * Similar finished contracts on the Bid Decision (#1991): `{ items, hidden, history }`, or null for someone who
   * doesn't read the Bid Decision. Only SORs the caller may open, with amounts only where they see the value.
   */
  async similarContracts(opportunityId) {
    const { data, error } = await supabase.rpc("costing_similar_contracts", { p_opportunity_id: opportunityId });
    if (error) fail(error);
    return data ?? null;
  },

  /** Finished SORs the caller may open, to add by hand (#1991). */
  async searchSimilar(opportunityId, term) {
    const { data, error } = await supabase.rpc("costing_similar_search", { p_opportunity_id: opportunityId, p_term: term });
    if (error) fail(error);
    return data ?? [];
  },

  /** "hidden" (Not similar), "shown" (its undo), "added" by hand, or "removed" (its undo), for this bid (#1991). */
  async markSimilar(opportunityId, sorId, action) {
    const { error } = await supabase.rpc("costing_similar_mark", { p_opportunity_id: opportunityId, p_similar_id: sorId, p_action: action });
    if (error) fail(error);
  },

  /** Unlocks a Go (#704): a reason is required, it is recorded, and the Go has to be taken again. */
  async unlockBid(matrixId, { reason } = {}) {
    if (!String(reason ?? "").trim()) throw new CostingRuleError("Write the reason for unlocking.", "22023");
    const { data, error } = await supabase.rpc("costing_unlock_bid", { p_matrix_id: matrixId, p_reason: reason });
    if (error) fail(error);
    return data;
  },

  /**
   * The Technical list: the SORs with rows given to a team the caller is on (RRD or IOE), each with how many
   * rows are judged. SOR names and counts only, no money (`costing_technical_list`). Refused for anyone
   * not on a team and not a Super Admin.
   */
  async technicalList() {
    // Read in pages: the server stops a list at 1,000 rows without an error.
    const data = await fetchAllRows(() =>
      supabase.rpc("costing_technical_list").order("opportunity_id", { ascending: true }),
    ).catch(fail);
    return shapeTechnicalList(data);
  },

  /**
   * The Costing Matrix page's rows (#606): every SOR with a Costing Matrix, with Planned and Actual
   * Revenue worked from the database's per-SOR totals and the summary's rates (`shapeMatrixPage`).
   * Closed Book only; the database refuses anyone else.
   */
  async matrixPage() {
    // Read in pages: the server stops a list at 1,000 rows without an error.
    const [rows, settings] = await Promise.all([
      fetchAllRows(() => supabase.rpc("costing_matrix_page").order("opportunity_id", { ascending: true })),
      costingMatrixService.getSettings(),
    ]);
    return shapeMatrixPage(rows, settings ?? DEFAULT_COSTING_SETTINGS);
  },

  /**
   * The evaluations that stand alone, started from an S0 and tied to no SOR (#966): the ones the caller reads, with the
   * figures their tier may see. Each row opens by its matrix id.
   */
  async standalonePage() {
    const [rows, settings] = await Promise.all([
      fetchAllRows(() => supabase.rpc("costing_standalone_page").order("matrix_id", { ascending: true })),
      costingMatrixService.getSettings(),
    ]);
    return shapeStandalonePage(rows, settings ?? DEFAULT_COSTING_SETTINGS);
  },

  /**
   * Starts an evaluation from an S0 number (#966). If the S0 already has one (standalone or on a SOR) that one is
   * opened and Odoo is not asked. Otherwise the lines and quantities are pulled from the sale order in Odoo; the
   * three ways it can fail are told apart with a `StandaloneStartError` whose `kind` is "not_s0", "not_found" or
   * "odoo_down". Resolves to `{ subjectId, existed, standalone }`: `subjectId` is what the window opens by.
   */
  async startStandalone({ s0Number, salesIncharge, pmsIncharge }) {
    if (!isS0Number(s0Number)) {
      throw new StandaloneStartError(STANDALONE_START_PROBLEM.NOT_S0, "That is not an S0 number. Type S0 and its digits, like S01237.");
    }
    const ref = normalizeS0(s0Number);
    const existing = await supabase.rpc("costing_s0_existing", { p_s0_number: ref });
    if (existing.error) throw standaloneError(existing.error);
    if (existing.data) return { subjectId: existing.data.subject_id, existed: true, standalone: existing.data.standalone };

    let reply;
    try {
      reply = await odooService.fetchOrderLines(ref);
    } catch {
      throw new StandaloneStartError(STANDALONE_START_PROBLEM.ODOO_DOWN, "Odoo could not be reached. Try again in a moment.");
    }
    if (reply?.success !== true) {
      if (reply?.found === false) throw new StandaloneStartError(STANDALONE_START_PROBLEM.NOT_FOUND, `No sale order ${ref} in Odoo.`);
      throw new StandaloneStartError(STANDALONE_START_PROBLEM.ODOO_DOWN, reply?.message || "Odoo could not be reached. Try again in a moment.");
    }
    const { data, error } = await supabase.rpc("costing_standalone_open", {
      p_s0_number: ref,
      p_sales_incharge: salesIncharge,
      p_pms_incharge: pmsIncharge,
      p_lines: linesFromOdoo(reply.items),
    });
    if (error) throw standaloneError(error);
    return { subjectId: data.subject_id, existed: Boolean(data.existed), standalone: Boolean(data.standalone) };
  },

  /** Changes the Sales in-charge and the Purchasing in-charge of a standalone evaluation (#966). Both must be named. */
  async setStandaloneIncharge(matrixId, { sales, pms }) {
    const { error } = await supabase.rpc("costing_standalone_set_incharge", {
      p_matrix_id: matrixId,
      p_sales_incharge: blankToNull(sales),
      p_pms_incharge: blankToNull(pms),
    });
    if (error) throw standaloneError(error);
  },

  /** Attaches a standalone evaluation to a SOR that has none (#966). From then on the SOR's rules decide who reads it. */
  async linkStandaloneToSor(matrixId, opportunityId) {
    const { data, error } = await supabase.rpc("costing_standalone_link", { p_matrix_id: matrixId, p_opportunity_id: opportunityId });
    if (error) throw standaloneError(error);
    return data;
  },
};

/** Why an evaluation could not be started from an S0 (#966): `kind` is "not_s0", "not_found" or "odoo_down". */
export class StandaloneStartError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "StandaloneStartError";
    this.kind = kind;
  }
}

/** A refusal from the standalone functions, in the database's own words; anything else as it came. */
function standaloneError(error) {
  const match = /^costing_standalone: (.+)$/.exec(error?.message ?? "");
  return match ? new Error(match[1].replace(/^./, (c) => c.toUpperCase()).replace(/([^.])$/, "$1.")) : error;
}

/** A duplicate preset name in words; anything else as it came. */
function presetError(error) {
  return error?.code === REFUSAL.DUPLICATE ? new Error("There is already a markup preset with that name.") : error;
}

async function insertLine(matrixId, columns) {
  const { data: last, error: lastError } = await supabase
    .from("costing_tender_lines")
    .select("position")
    .eq("matrix_id", matrixId)
    .order("position", { ascending: false })
    .limit(1);
  if (lastError) throw lastError;
  const position = (last?.[0]?.position ?? 0) + 1;

  const { data, error } = await supabase
    .from("costing_tender_lines")
    .insert({ matrix_id: matrixId, position, ...columns })
    .select("id")
    .single();
  if (error) fail(error);
  return data.id;
}

async function writePrices(lineId, fields) {
  const patch = priceColumns(fields);
  if (Object.keys(patch).length === 0) return;
  const { error } = await supabase.rpc("costing_set_money", {
    p_table: "costing_tender_line_prices",
    p_row: lineId,
    p_patch: patch,
  });
  if (error) fail(error);
}

/** Writes money columns through `costing_set_money` (the caller usually cannot select a money table). */
async function writeMoney(table, rowId, patch) {
  if (Object.keys(patch).length === 0) return;
  const { error } = await supabase.rpc("costing_set_money", { p_table: table, p_row: rowId, p_patch: patch });
  if (error) fail(error);
}
