// Pure and runtime-agnostic: imported by the yearly-record edge function and by
// the frontend test runner. No Deno/Node/browser imports here.
//
// What goes in each Excel file of a yearly record (#1847, spec #1845).
//
// A year is the records CREATED in it, in Manila time. Lines under a record
// (items, payments, members) follow their record, whenever they were added.
//
// Left out, the way the app's own lists leave them out:
//   - a deleted SOR (is_deleted) and a Scratch (test) SOR (is_scratch), as in the
//     SOR Register; an S0 Evaluation of either;
//   - a Purchase Request or Canvass of a Scratch SOR (test data), and a deleted
//     request (deleted_at). A request of a deleted SOR stays: its list shows it;
//   - a task with status DELETED;
//   - a date of an Activity series that was only replaced by a later change.
// Kept: retail and archived SORs, and everything cancelled or declined. Those are
// records, and their Status column says so.

/** The files of one record, in the order they are made. The migration lists the same keys. */
export const YEARLY_MODULES = [
  { key: "sors", name: "SORs" },
  { key: "s0_evaluations", name: "S0 Evaluations" },
  { key: "purchase_requests", name: "Purchase Requests" },
  { key: "canvasses", name: "Canvasses" },
  { key: "ipas", name: "IPAS" },
  { key: "transmittals", name: "Transmittals" },
  { key: "tasks", name: "Tasks" },
  { key: "group_tasks", name: "Group Tasks" },
  { key: "time_off_overtime", name: "Time off and overtime" },
  { key: "activities", name: "Activities" },
];

export const yearlyModuleName = (key: string) => YEARLY_MODULES.find((m) => m.key === key)?.name ?? key;

/** The year's first instant and the next year's, in Manila (UTC+8, no daylight saving). */
export const manilaYearRange = (year: number) => ({
  from: new Date(`${year}-01-01T00:00:00+08:00`).toISOString(),
  to: new Date(`${year + 1}-01-01T00:00:00+08:00`).toISOString(),
});

// ── Words on screen ─────────────────────────────────────────────────────────
// The same words as src/constants and the services; yearlyRecordWords.test.js
// fails when one of them changes and this copy does not.
export const WORDS = {
  projectType: { SSP: "SSP — Single Salesperson Project", CP: "CP — Collaborative Project", STRATEGIC: "Strategic Project" },
  stage: {
    LEAD: "Lead",
    PROPOSAL_SUBMITTED: "Proposal Submitted",
    QUALIFIED: "Qualified",
    FOR_BIDDING: "For Bidding",
    BID_SUBMITTED: "Bid Submitted",
    NEGOTIATION: "Negotiation",
    AWARDED: "Awarded",
    PAYMENT_VERIFICATION: "Payment Verification",
    PO_RECEIVED: "PO Received",
    PROJECT_DELIVERY: "Project Delivery",
    COLLECTION: "Collection",
    CLOSED_WON: "Closed Won",
    RETENTION: "Retention",
    CLOSED_LOST: "Closed Lost",
  },
  itemStatus: {
    not_checked: "Not checked",
    available: "Available",
    to_purchase: "To purchase",
    still_canvassing: "Still canvassing",
    purchased: "Purchased",
    received: "Received",
    cannot_source: "Cannot source",
    cancelled: "Cancelled",
  },
  approval: { waiting: "Waiting", approved: "Approved", declined: "Declined" },
  ipasState: { open: "Open", filed: "Filed", cancelled: "Cancelled" },
  ipasStatus: {
    order_draft: "Order-Draft",
    for_payment: "For Payment",
    ordered: "Ordered",
    in_production: "In Production",
    ready_for_shipment: "Ready for Shipment",
    shipped: "Shipped / Picked Up",
    in_transit: "In Transit",
    customs: "Customs / Port Hold",
    local_hub: "Arrived at Local Hub",
    out_for_delivery: "Out for Delivery",
    delivered: "Delivered",
    done: "Done",
    processing: "In Production",
    payment_approval: "Payment Approval",
  },
  ipasPriority: { very_high: "Very High", high: "High", medium: "Medium" },
  ipasSource: { import: "Import", local: "Local" },
  ipasPurpose: { project: "Project", inventory: "Inventory", supplies: "Supplies", events: "Events" },
  ipasWithholding: { "1": "1%", "2": "2%", not_applicable: "Not applicable" },
  ipasPaymentKind: { down_payment: "Down payment", payment: "Payment", full_payment: "Full payment", shipping_fee: "Shipping fee" },
  transmittalState: {
    draft: "Draft",
    warehouse_checking: "Waiting on Warehouse",
    warehouse_releasing: "Waiting on release",
    technical_inspection: "Waiting on Technical",
    awaiting_check: "Awaiting Check by",
    closed: "Closed",
    cancelled: "Cancelled",
  },
  transmittalOrigin: { purchasing: "Purchasing", logistics: "Logistics", warehouse: "Warehouse", other: "Others" },
  transmittalPriority: { high: "High", medium: "Medium", low: "Low" },
  rating: { gc: "GC", na: "NA" },
  taskPriority: { LOW: "Low", MEDIUM: "Medium", HIGH: "High" },
  compliance: { complies: "Complies", deviates: "Deviates" },
  componentStatus: { source_out: "Source Out", stockable: "Stockable" },
  componentAvailability: { available: "Available", for_order: "For Order" },
  componentSource: { local: "Local", import: "Import" },
  taskStatus: {
    INCOMPLETE: "Incomplete",
    "AWAITING APPROVAL": "Awaiting approval",
    COMPLETED: "Completed",
    "NOT APPROVED": "Not approved",
    ON_HOLD: "On hold",
    CANCELLED: "Cancelled",
    DELETED: "Deleted",
  },
  groupTaskStatus: {
    ACTIVE: "Active",
    AWAITING_EVALUATION: "Awaiting evaluation",
    HR_PENDING: "HR pending",
    HR_VERIFIED: "HR verified",
    ON_HOLD: "On hold",
    CANCELLED: "Cancelled",
  },
  activityStage: {
    PENDING_HEAD: "Waiting for head",
    PENDING_HR: "Waiting for HR",
    RETURNED: "Returned",
    APPROVED: "Approved",
    DECLINED: "Declined",
    CANCELLED: "Cancelled",
  },
  activityType: { MEETING: "Meeting", ADMIN_TASK: "Admin Task", OPERATIONS_TASK: "Operations Task", EVENT: "Event", GROUP_TASK: "Group Task" },
  meetingType: { ONSITE: "Onsite", ONLINE: "Online", HYBRID: "Hybrid" },
  // Time off and overtime statuses (hr/offsets leaveDisplay.js).
  leaveStatus: {
    PENDING: "Pending",
    APPROVED: "Approved",
    APPROVED_OFFSET: "Approved · Offset",
    APPROVED_PAID: "Approved · Paid OT",
    REJECTED: "Declined",
  },
};

/** The word for a stored value; a value with no word of its own reads without underscores. */
const word = (words: Record<string, string>, value: any) =>
  value === null || value === undefined || value === "" ? null : (words[value] ?? String(value).replace(/_/g, " "));

// ── Cells ───────────────────────────────────────────────────────────────────
const manilaParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** A moment as "2026-03-05 14:30" in Manila: plain text that sorts in date order. */
export function manilaStamp(value: any): string | null {
  if (!value) return null;
  const p = Object.fromEntries(manilaParts.formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

const day = (value: any) => (value ? String(value).slice(0, 10) : null);
const clock = (value: any) => (value ? String(value).slice(0, 5) : null);
const yesNo = (value: any) => (value === null || value === undefined ? null : value ? "Yes" : "No");
const num = (value: any) => (value === null || value === undefined || value === "" ? null : Number(value));
const text = (value: any) => (value === null || value === undefined || value === "" ? null : String(value));

// ── Reading ─────────────────────────────────────────────────────────────────
/** One read, in rows. PostgREST stops at 1,000 rows without saying so. */
const PAGE = 1000;
/** Ids per `.in()` filter, so the request address stays short enough. */
const ID_CHUNK = 100;

/**
 * Every row a query gives, read in pages after the last key seen (never by row
 * number, so a row added or removed meanwhile cannot push another one out).
 */
async function readAll(query: () => any, key = "id"): Promise<any[]> {
  const rows: any[] = [];
  let last: any = null;
  for (;;) {
    let page = query().order(key, { ascending: true }).limit(PAGE);
    if (last !== null) page = page.gt(key, last);
    const { data, error } = await page;
    if (error) throw new Error(error.message);
    if (!data?.length) return rows;
    rows.push(...data);
    last = data[data.length - 1][key];
  }
}

/** Every row of `table` whose `column` is one of `ids`. `key` must be unique in the table. */
async function readFor(db: any, table: string, column: string, ids: any[], select = "*", key = "id") {
  const unique = [...new Set(ids.filter(Boolean))];
  const rows: any[] = [];
  for (let at = 0; at < unique.length; at += ID_CHUNK) {
    const chunk = unique.slice(at, at + ID_CHUNK);
    rows.push(...(await readAll(() => db.from(table).select(select).in(column, chunk), key)));
  }
  return rows;
}

/** A table keyed by two columns, which one key cannot page. */
async function readPairs(db: any, table: string, column: string, other: string, ids: any[]) {
  const rows: any[] = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    const chunk = ids.slice(at, at + ID_CHUNK);
    for (let from = 0; ; ) {
      const { data, error } = await db
        .from(table)
        .select(`${column}, ${other}`)
        .in(column, chunk)
        .order(column, { ascending: true })
        .order(other, { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      if (!data?.length) break;
      rows.push(...data);
      from += data.length;
    }
  }
  return rows;
}

/** The records of `table` created in the year, oldest first. */
async function createdIn(db: any, table: string, year: number) {
  const { from, to } = manilaYearRange(year);
  const rows = await readAll(() => db.from(table).select("*").gte("created_at", from).lt("created_at", to));
  return rows.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

const byId = (rows: any[], key = "id") => new Map<any, any>(rows.map((row) => [row[key], row]));
const grouped = (rows: any[], key: string) => {
  const map = new Map<any, any[]>();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key])!.push(row);
  }
  return map;
};

/** id -> name for a list table, read whole (employees include people who have left). */
async function names(db: any, table: string, column = "name") {
  const rows = await readAll(() => db.from(table).select(`id, ${column}`));
  const map = new Map(rows.map((r) => [r.id, r[column]]));
  return (id: any) => (id ? (map.get(id) ?? null) : null);
}

const lines = (rows: any[] | undefined, order = "sort_order") =>
  [...(rows ?? [])].sort((a, b) => (a[order] > b[order] ? 1 : a[order] < b[order] ? -1 : 0));

/** A sheet from its columns: `[heading, row => cell]`. */
const sheet = (sheetName: string, columns: [string, (row: any) => any][], rows: any[]) => ({
  sheetName,
  header: columns.map(([heading]) => heading),
  rows: rows.map((row) => columns.map(([, cell]) => cell(row) ?? null)),
});

/** The SORs a set of records points at, deleted and test ones included. */
const sorsFor = async (db: any, ids: any[]) =>
  byId(await readFor(db, "sales_opportunities", "id", ids, "id, opportunity_no, sales_reference, client_name, project_title, is_deleted, is_scratch"));

// ── The modules ─────────────────────────────────────────────────────────────
const BUILDERS: Record<string, (db: any, year: number) => Promise<any[]>> = {
  async sors(db, year) {
    const sors = (await createdIn(db, "sales_opportunities", year)).filter((s) => !s.is_deleted && !s.is_scratch);
    const person = await names(db, "employees");
    const stage = await names(db, "flow_stages");
    // Lead Sources are a list people edit: the screen shows its label.
    const sources = byId(await readAll(() => db.from("crm_lead_sources").select("value, label"), "value"), "value");
    const items = grouped(await readFor(db, "sales_opportunity_items", "opportunity_id", sors.map((s) => s.id)), "opportunity_id");
    return [
      sheet("SORs", [
        ["SOR number", (s) => s.opportunity_no],
        ["Sales Reference", (s) => s.sales_reference],
        ["Created", (s) => manilaStamp(s.created_at)],
        ["Registration date", (s) => day(s.registration_date)],
        ["Registered by", (s) => person(s.registered_by)],
        ["Client", (s) => s.client_name],
        ["Contact person", (s) => s.contact_person],
        ["Project title", (s) => s.project_title],
        ["Project type", (s) => word(WORDS.projectType, s.project_type)],
        ["Stage", (s) => stage(s.flow_stage_id) ?? word(WORDS.stage, s.status)],
        ["Lead source", (s) => sources.get(s.lead_source)?.label ?? text(s.lead_source)],
        ["Lead source detail", (s) => s.lead_source_detail],
        ["ITB number", (s) => s.itb_number],
        ["Expected value", (s) => num(s.expected_value)],
        ["Expected award date", (s) => day(s.expected_award_date)],
        ["Deal owner", (s) => person(s.deal_owner_id)],
        ["Closing Sales", (s) => person(s.closing_sales_id)],
        ["Sales Director", (s) => person(s.sales_director_id)],
        ["Support Sales 1", (s) => person(s.support_sales_1_id)],
        ["Support Sales 2", (s) => person(s.support_sales_2_id)],
        ["Date of award", (s) => day(s.date_of_award)],
        ["PO date", (s) => day(s.po_date)],
        ["Contract Date", (s) => day(s.contract_date)],
        ["Date of PDI", (s) => day(s.date_of_pdi)],
        ["Date of delivery", (s) => day(s.date_of_delivery)],
        ["Lost reason", (s) => s.lost_reason],
        ["Retail", (s) => yesNo(s.is_retail)],
        ["Archived", (s) => yesNo(Boolean(s.archived_at))],
      ], sors),
      sheet("Items", [
        ["SOR number", (i) => i.sor.opportunity_no],
        ["Product", (i) => i.product_name],
        ["Quantity", (i) => num(i.quantity)],
        ["Unit", (i) => i.unit],
        ["Unit price", (i) => num(i.unit_price)],
        ["Removed from S0", (i) => yesNo(i.removed_from_s0)],
      ], sors.flatMap((sor) => lines(items.get(sor.id)).map((item) => ({ ...item, sor })))),
    ];
  },

  async s0_evaluations(db, year) {
    const all = await createdIn(db, "costing_matrices", year);
    const sors = await sorsFor(db, all.map((m) => m.opportunity_id));
    const matrices = all.filter((m) => {
      const sor = sors.get(m.opportunity_id);
      return !sor?.is_deleted && !sor?.is_scratch;
    });
    const person = await names(db, "employees");
    const s0 = (m: any) => text(m.s0_number) ?? sors.get(m.opportunity_id)?.sales_reference ?? null;
    const tender = await readFor(db, "costing_tender_lines", "matrix_id", matrices.map((m) => m.id));
    const tenderIds = tender.map((l) => l.id);
    const linePrices = byId(await readFor(db, "costing_tender_line_prices", "tender_line_id", tenderIds, "*", "tender_line_id"), "tender_line_id");
    const components = await readFor(db, "costing_components", "tender_line_id", tenderIds);
    const costs = byId(await readFor(db, "costing_component_costs", "component_id", components.map((c) => c.id), "*", "component_id"), "component_id");
    const tenderOf = grouped(tender, "matrix_id");
    const componentsOf = grouped(components, "tender_line_id");
    const lineRows = matrices.flatMap((m) =>
      lines(tenderOf.get(m.id), "position").map((line, at) => ({ ...line, m, no: at + 1 })),
    );
    return [
      sheet("S0 Evaluations", [
        ["S0", s0],
        ["SOR number", (m) => sors.get(m.opportunity_id)?.opportunity_no],
        ["Client", (m) => sors.get(m.opportunity_id)?.client_name],
        ["Project title", (m) => sors.get(m.opportunity_id)?.project_title],
        ["Created", (m) => manilaStamp(m.created_at)],
        ["Created by", (m) => person(m.created_by)],
        ["Sales in charge", (m) => person(m.sales_incharge_id)],
        ["Technical in charge", (m) => person(m.technical_incharge_id)],
        ["Purchasing in charge", (m) => person(m.purchasing_incharge_id)],
        ["Compliance officer", (m) => person(m.compliance_officer_id)],
        ["Compliance", (m) => word(WORDS.compliance, m.compliance)],
        ["Compliance note", (m) => m.compliance_note],
        ["ABC total", (m) => num(m.abc_total)],
        ["Offer total", (m) => num(m.offer_total)],
        ["Bid submitted", (m) => manilaStamp(m.bid_submitted_at)],
      ], matrices),
      sheet("Lines", [
        ["S0", (l) => s0(l.m)],
        ["Line", (l) => l.no],
        ["Tender specification", (l) => l.tender_specification],
        ["Quantity", (l) => num(l.quantity)],
        ["Unit", (l) => l.unit],
        ["ABC unit price", (l) => num(linePrices.get(l.id)?.abc_unit)],
        ["Final offer unit price", (l) => num(linePrices.get(l.id)?.final_offer_unit)],
      ], lineRows),
      sheet("Components", [
        ["S0", (c) => s0(c.line.m)],
        ["Line", (c) => c.line.no],
        ["Component", (c) => c.name],
        ["Offer specification", (c) => c.offer_specification],
        ["Brand", (c) => c.brand],
        ["Quantity", (c) => num(c.quantity)],
        ["Unit", (c) => c.unit],
        ["Status", (c) => word(WORDS.componentStatus, c.status)],
        ["Availability", (c) => word(WORDS.componentAvailability, c.availability)],
        ["Source", (c) => word(WORDS.componentSource, c.source)],
        ["PO / RFQ no.", (c) => c.po_rfq_no],
        ["Acquire unit cost", (c) => num(costs.get(c.id)?.acquire_unit)],
        ["Final acquire unit cost", (c) => num(costs.get(c.id)?.final_acquire_unit)],
        ["Markup factor", (c) => num(costs.get(c.id)?.markup_factor)],
      ], lineRows.flatMap((line) => lines(componentsOf.get(line.id), "position").map((c) => ({ ...c, line })))),
    ];
  },

  async purchase_requests(db, year) {
    const all = (await createdIn(db, "purchase_requests", year)).filter((r) => !r.deleted_at);
    const sors = await sorsFor(db, all.flatMap((r) => [r.opportunity_id, r.for_opportunity_id]));
    const requests = all.filter((r) => !sors.get(r.opportunity_id)?.is_scratch);
    const person = await names(db, "employees");
    const type = await names(db, "purchase_request_types", "label");
    const items = grouped(await readFor(db, "purchase_request_items", "request_id", requests.map((r) => r.id)), "request_id");
    const sorOf = (r: any) => sors.get(r.opportunity_id ?? r.for_opportunity_id);
    return [
      sheet("Purchase Requests", [
        ["Request", (r) => r.pr_number],
        ["Type", (r) => type(r.type_id)],
        ["Title", (r) => r.title],
        ["SOR number", (r) => sorOf(r)?.opportunity_no],
        ["Sales Reference", (r) => sorOf(r)?.sales_reference],
        ["Project title", (r) => sorOf(r)?.project_title],
        ["Created", (r) => manilaStamp(r.created_at)],
        ["Created by", (r) => person(r.created_by)],
        ["Buyer", (r) => person(r.buyer_id)],
        ["Approval", (r) => word(WORDS.approval, r.approval_state)],
        ["Approval by", (r) => person(r.approval_by)],
        ["Approval at", (r) => manilaStamp(r.approval_at)],
        ["Approval reason", (r) => r.approval_reason],
      ], requests),
      sheet("Items", [
        ["Request", (i) => i.request.pr_number],
        ["Product", (i) => i.name],
        ["Description", (i) => i.description],
        ["Quantity", (i) => num(i.quantity)],
        ["Unit", (i) => i.unit],
        ["Status", (i) => word(WORDS.itemStatus, i.status)],
        ["P0 number", (i) => i.po_number],
        ["IPAS", (i) => i.ipas_number],
        ["Requested by", (i) => person(i.requested_by)],
        ["Removed", (i) => yesNo(Boolean(i.removed_at))],
      ], requests.flatMap((request) => lines(items.get(request.id), "created_at").map((item) => ({ ...item, request })))),
    ];
  },

  async canvasses(db, year) {
    const all = await createdIn(db, "request_canvasses", year);
    const requests = byId(await readFor(db, "purchase_requests", "id", all.map((c) => c.request_id)));
    const sors = await sorsFor(db, [...requests.values()].flatMap((r: any) => [r.opportunity_id, r.for_opportunity_id]));
    const canvasses = all.filter((c) => {
      const request = requests.get(c.request_id);
      return request && !request.deleted_at && !sors.get(request.opportunity_id)?.is_scratch;
    });
    const person = await names(db, "employees");
    const ids = canvasses.map((c) => c.id);
    const suppliers = await readFor(db, "request_canvass_suppliers", "canvass_id", ids);
    const quotes = await readFor(db, "request_canvass_quotes", "canvass_id", ids);
    const prices = byId(await readFor(db, "request_canvass_quote_prices", "quote_id", quotes.map((q) => q.id), "*", "quote_id"), "quote_id");
    const itemIds = quotes.map((q) => q.item_id);
    const items = byId(await readFor(db, "purchase_request_items", "id", itemIds, "id, name, unit, quantity"));
    const winners = byId(await readFor(db, "request_canvass_winners", "item_id", itemIds, "*", "item_id"), "item_id");
    const suppliersOf = grouped(suppliers, "canvass_id");
    const quotesOf = grouped(quotes, "supplier_id");
    const request = (c: any) => requests.get(c.request_id);
    const sorOf = (c: any) => sors.get(request(c).opportunity_id ?? request(c).for_opportunity_id);
    const won = (q: any) => winners.get(q.item_id)?.supplier_id === q.supplier_id;
    const supplierRows = canvasses.flatMap((c) => lines(suppliersOf.get(c.id)).map((s) => ({ ...s, canvass: c })));
    return [
      sheet("Canvasses", [
        ["Canvass", (c) => c.number],
        ["Request", (c) => request(c).pr_number],
        ["Title", (c) => request(c).title],
        ["SOR number", (c) => sorOf(c)?.opportunity_no],
        ["Project title", (c) => sorOf(c)?.project_title],
        ["Canvasser", (c) => person(c.canvasser_id)],
        ["Suppliers", (c) => suppliersOf.get(c.id)?.length ?? 0],
        ["Created", (c) => manilaStamp(c.created_at)],
        ["Created by", (c) => person(c.created_by)],
      ], canvasses),
      sheet("Suppliers", [
        ["Canvass", (s) => s.canvass.number],
        ["Supplier", (s) => s.supplier_name],
        ["Currency", (s) => s.currency],
        ["Valid until", (s) => day(s.valid_until)],
        ["Lead time", (s) => s.lead_time],
        ["Quality note", (s) => s.quality_note],
      ], supplierRows),
      sheet("Prices", [
        ["Canvass", (q) => q.supplier.canvass.number],
        ["Supplier", (q) => q.supplier.supplier_name],
        ["Product", (q) => items.get(q.item_id)?.name],
        ["Quantity", (q) => num(items.get(q.item_id)?.quantity)],
        ["Unit", (q) => items.get(q.item_id)?.unit],
        ["Brand", (q) => q.brand],
        ["Description", (q) => q.description],
        ["Currency", (q) => q.supplier.currency],
        ["Unit price", (q) => num(prices.get(q.id)?.unit_price)],
        ["Winner", (q) => yesNo(won(q))],
        ["Winner reason", (q) => (won(q) ? winners.get(q.item_id)?.reason : null)],
        ["Source link", (q) => q.source_link],
        ["Remarks", (q) => q.remarks],
      ], supplierRows.flatMap((supplier) => lines(quotesOf.get(supplier.id), "created_at").map((q) => ({ ...q, supplier })))),
    ];
  },

  async ipas(db, year) {
    const records = await createdIn(db, "ipas", year);
    const ids = records.map((r) => r.id);
    const person = await names(db, "employees");
    const option = await names(db, "ipas_options", "label");
    const links = await readFor(db, "ipas_sors", "ipas_id", ids);
    const sors = await sorsFor(db, links.map((l) => l.opportunity_id));
    const linksOf = grouped(links, "ipas_id");
    const payments = grouped(await readFor(db, "ipas_payments", "ipas_id", ids), "ipas_id");
    const charges = grouped(await readFor(db, "ipas_charges", "ipas_id", ids), "ipas_id");
    const under = (map: Map<any, any[]>, date: string) =>
      records.flatMap((ipas) => lines(map.get(ipas.id), date).map((row) => ({ ...row, ipas })));
    const currency = (r: any) => r.odoo_copy?.po?.currency ?? null;
    return [
      sheet("IPAS", [
        ["IPAS No.", (r) => r.number],
        ["P0 No.", (r) => r.po_number],
        ["Created", (r) => manilaStamp(r.created_at)],
        ["Created by", (r) => person(r.created_by)],
        ["Entity", (r) => text(r.entity_override) ?? r.odoo_copy?.po?.company],
        ["Supplier", (r) => r.odoo_copy?.supplier?.name],
        ["Project / SO No.", (r) =>
          (linksOf.get(r.id) ?? [])
            .map((l) => sors.get(l.opportunity_id))
            .filter(Boolean)
            .map((s: any) => [s.sales_reference ?? s.opportunity_no, s.project_title].filter(Boolean).join(" · "))
            .join("; ") || null],
        ["Purpose", (r) => word(WORDS.ipasPurpose, r.purpose)],
        ["Priority", (r) => word(WORDS.ipasPriority, r.priority)],
        ["Source", (r) => word(WORDS.ipasSource, r.source)],
        ["State", (r) => word(WORDS.ipasState, r.state)],
        ["Status", (r) => word(WORDS.ipasStatus, r.status)],
        ["On-Hold", (r) => yesNo(r.on_hold)],
        ["Currency", currency],
        ["Amount", (r) => num(r.odoo_copy?.po?.amount_total)],
        ["Withholding (2307)", (r) => word(WORDS.ipasWithholding, r.withholding)],
        ["PI number", (r) => r.pi_number],
        ["Filed", (r) => manilaStamp(r.filed_at)],
        ["Cancel reason", (r) => r.cancel_reason],
        ["Remarks", (r) => r.remarks],
      ], records),
      sheet("Payments", [
        ["IPAS No.", (p) => p.ipas.number],
        ["Paid on", (p) => day(p.paid_on)],
        ["Kind", (p) => word(WORDS.ipasPaymentKind, p.kind)],
        ["Currency", (p) => currency(p.ipas)],
        ["Amount", (p) => num(p.amount)],
        ["PHP debited", (p) => num(p.php_debited)],
        ["Forex rate", (p) => num(p.forex_rate)],
        ["Charge fee (PHP)", (p) => num(p.charge_fee_php)],
        ["Doc stamp (PHP)", (p) => num(p.doc_stamp_php)],
        ["Misc fee (PHP)", (p) => num(p.misc_fee_php)],
        ["Method", (p) => text(p.method_other) ?? option(p.method_id)],
        ["Check no.", (p) => p.check_no],
        ["Recorded by", (p) => person(p.created_by)],
      ], under(payments, "paid_on")),
      sheet("Charges", [
        ["IPAS No.", (c) => c.ipas.number],
        ["Charge", (c) => option(c.kind_id)],
        ["Charged on", (c) => day(c.charged_on)],
        ["Amount (PHP)", (c) => num(c.amount_php)],
        ["Currency", (c) => c.currency],
        ["Amount (foreign)", (c) => num(c.amount_foreign)],
        ["Rate", (c) => num(c.rate)],
        ["Recorded by", (c) => person(c.created_by)],
      ], under(charges, "charged_on")),
    ];
  },

  async transmittals(db, year) {
    const slips = await createdIn(db, "transmittals", year);
    const person = await names(db, "employees");
    const found = grouped(await readFor(db, "transmittal_lines", "transmittal_id", slips.map((t) => t.id)), "transmittal_id");
    const all = slips.flatMap((slip) => lines(found.get(slip.id), "position").map((line) => ({ ...line, slip })));
    const sors = await sorsFor(db, all.map((l) => l.opportunity_id));
    const ipas = byId(await readFor(db, "ipas", "id", all.map((l) => l.ipas_id), "id, number, po_number"));
    return [
      sheet("Transmittals", [
        ["TG03", (t) => t.number],
        ["Company", (t) => t.entity],
        ["Created", (t) => manilaStamp(t.created_at)],
        ["Prepared", (t) => manilaStamp(t.prepared_on)],
        ["Prepared by", (t) => person(t.prepared_by)],
        ["Origin", (t) => (t.origin === "other" && t.origin_other) || word(WORDS.transmittalOrigin, t.origin)],
        ["Priority", (t) => word(WORDS.transmittalPriority, t.priority)],
        ["State", (t) => word(WORDS.transmittalState, t.state)],
        ["Lines", (t) => found.get(t.id)?.length ?? 0],
        ["Submitted", (t) => manilaStamp(t.submitted_at)],
        ["Check by (first)", (t) => person(t.check_by_first_id)],
        ["Check by (second)", (t) => person(t.check_by_second_id)],
        ["Closed", (t) => manilaStamp(t.closed_at)],
        ["Cancel reason", (t) => t.cancel_reason],
      ], slips),
      sheet("Lines", [
        ["TG03", (l) => l.slip.number],
        ["Line", (l) => num(l.position)],
        ["Description", (l) => l.description],
        ["Quantity", (l) => num(l.quantity)],
        ["Unit", (l) => l.unit],
        ["Quantity received", (l) => num(l.quantity_received)],
        ["IPAS No.", (l) => ipas.get(l.ipas_id)?.number],
        ["P0 No.", (l) => ipas.get(l.ipas_id)?.po_number],
        ["SOR number", (l) => sors.get(l.opportunity_id)?.opportunity_no],
        ["Serial numbers", (l) => l.serial_numbers],
        ["Box quantity", (l) => l.box_quantity],
        ["Warehouse in charge", (l) => person(l.wh_in_charge_id)],
        ["Warehouse rating", (l) => word(WORDS.rating, l.wh_rating)],
        ["Warehouse remark", (l) => l.wh_remark],
        ["Technical in charge", (l) => person(l.tech_in_charge_id)],
        ["Technical rating", (l) => word(WORDS.rating, l.tech_rating)],
        ["Technical remark", (l) => l.tech_remark],
      ], all),
    ];
  },

  async tasks(db, year) {
    const tasks = (await createdIn(db, "tasks", year)).filter((t) => t.status !== "DELETED");
    const person = await names(db, "employees");
    const sors = await sorsFor(db, tasks.map((t) => t.opportunity_id));
    const categories = byId(await readAll(() => db.from("categories").select("*")), "category_id");
    return [
      sheet("Tasks", [
        ["Created", (t) => manilaStamp(t.created_at)],
        ["Submitted by", (t) => person(t.logged_by)],
        ["Reported to", (t) => person(t.reported_to)],
        ["Category", (t) => categories.get(t.category_id)?.description ?? t.category_id],
        ["Project title", (t) => t.project_title],
        ["Task description", (t) => t.task_description],
        ["Checklist", (t) => checklistText(t.checklist)],
        ["Priority", (t) => word(WORDS.taskPriority, t.priority)],
        ["Status", (t) => word(WORDS.taskStatus, t.status)],
        ["Start", (t) => manilaStamp(t.start_at)],
        ["End", (t) => manilaStamp(t.end_at)],
        ["Grade", (t) => num(t.grade)],
        ["Graded by", (t) => person(t.evaluated_by)],
        ["Graded at", (t) => manilaStamp(t.evaluated_at)],
        ["Remarks", (t) => t.remarks],
        ["HR verified", (t) => yesNo(Boolean(t.hr_verified))],
        ["HR remarks", (t) => t.hr_remarks],
        ["SOR number", (t) => sors.get(t.opportunity_id)?.opportunity_no],
        ["Cancel reason", (t) => t.cancel_reason],
      ], tasks),
    ];
  },

  async group_tasks(db, year) {
    const tasks = await createdIn(db, "committee_tasks", year);
    const person = await names(db, "employees");
    const sors = await sorsFor(db, tasks.map((t) => t.opportunity_id));
    const members = grouped(await readFor(db, "committee_task_members", "committee_task_id", tasks.map((t) => t.id)), "committee_task_id");
    return [
      sheet("Group Tasks", [
        ["Title", (t) => t.title],
        ["Description", (t) => t.description],
        ["Created", (t) => manilaStamp(t.created_at)],
        ["Created by", (t) => person(t.created_by)],
        ["Start date", (t) => day(t.start_date)],
        ["Due date", (t) => manilaStamp(t.due_date)],
        ["Status", (t) => word(WORDS.groupTaskStatus, t.status)],
        ["Evaluator", (t) => person(t.evaluator_id)],
        ["HR verified", (t) => yesNo(Boolean(t.hr_verified))],
        ["HR verified by", (t) => person(t.hr_verified_by)],
        ["HR remarks", (t) => t.hr_remarks],
        ["SOR number", (t) => sors.get(t.opportunity_id)?.opportunity_no],
        ["Cancel reason", (t) => t.cancel_reason],
      ], tasks),
      sheet("Members", [
        ["Group Task", (m) => m.task.title],
        ["Member", (m) => person(m.employee_id)],
        ["Role", (m) => text(m.custom_role) ?? m.role],
        ["Task description", (m) => m.task_description],
        ["Status", (m) => text(m.status)],
        ["Grade", (m) => num(m.grade)],
        ["Grade remarks", (m) => m.grade_remarks],
        ["Graded by", (m) => person(m.rated_by)],
      ], tasks.flatMap((task) => lines(members.get(task.id), "created_at").map((m) => ({ ...m, task })))),
    ];
  },

  async time_off_overtime(db, year) {
    const person = await names(db, "employees");
    const company = await names(db, "companies");
    const category = await names(db, "hr_leave_categories", "label");
    const rows: any[] = [];
    for (const [table, type] of TIME_OFF_TABLES) {
      for (const row of await createdIn(db, table, year)) rows.push({ ...row, type });
    }
    rows.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    return [
      sheet("Time off and overtime", [
        ["Type", (r) => r.type],
        ["Employee", (r) => person(r.employee_id)],
        ["Company", (r) => company(r.company_id)],
        ["Filed", (r) => manilaStamp(r.created_at)],
        ["Date", (r) => day(r.date)],
        ["Start time", (r) => clock(r.actual_start_time ?? r.start_time)],
        ["End time", (r) => clock(r.actual_end_time ?? r.end_time)],
        ["Scheduled start", (r) => clock(r.original_start_time)],
        ["Scheduled end", (r) => clock(r.original_end_time)],
        ["Hours", (r) => num(r.hours)],
        ["Approved hours", (r) => num(r.approved_hours)],
        ["Category", (r) => category(r.category_id)],
        ["Reason", (r) => r.reason],
        ["Status", (r) => word(WORDS.leaveStatus, r.status)],
        ["Head", (r) => person(r.head_id)],
        ["Head decision", (r) => word(WORDS.leaveStatus, r.head_status)],
        ["Head decided", (r) => manilaStamp(r.head_decided_at)],
        ["Head note", (r) => r.head_note],
        ["HR", (r) => person(r.hr_processed_by)],
        ["HR decided", (r) => manilaStamp(r.hr_processed_at)],
        ["HR notes", (r) => r.hr_notes],
      ], rows),
    ];
  },

  async activities(db, year) {
    const all = await createdIn(db, "meeting_requests", year);
    const activities = all.filter(
      (a) => !(a.series_id && a.status === "CANCELLED" && String(a.cancel_reason ?? "").startsWith(REPLACED_REASON)),
    );
    const ids = activities.map((a) => a.id);
    const person = await names(db, "employees");
    const venue = await names(db, "calendar_venues");
    // The names HR gave the types in Settings > Activities.
    const { data: settings, error } = await db.from("activity_type_settings").select("activity_type, name");
    if (error) throw new Error(error.message);
    const typeName = { ...WORDS.activityType, ...Object.fromEntries((settings ?? []).map((t: any) => [t.activity_type, t.name])) };
    const days = grouped(await readFor(db, "meeting_request_days", "request_id", ids), "request_id");
    const participants = grouped(await readPairs(db, "meeting_request_participants", "request_id", "employee_id", ids), "request_id");
    return [
      sheet("Activities", [
        ["Type", (a) => word(typeName, a.activity_type)],
        ["Purpose", (a) => a.purpose],
        ["Filed", (a) => manilaStamp(a.created_at)],
        ["Filed by", (a) => person(a.applicant_id)],
        ["Starts", (a) => manilaStamp(a.starts_at)],
        ["Ends", (a) => manilaStamp(a.ends_at)],
        ["Days", (a) => days.get(a.id)?.length ?? 1],
        ["Meeting type", (a) => (a.activity_type === "MEETING" ? word(WORDS.meetingType, a.meeting_type) : null)],
        ["Venue", (a) => venue(a.venue_id)],
        ["Lead", (a) => person(a.facilitator_id)],
        ["Participants", (a) => (participants.get(a.id) ?? []).map((p) => person(p.employee_id)).filter(Boolean).sort().join(", ") || null],
        ["Guests", (a) => (a.guests ?? []).join(", ") || null],
        ["Approval", (a) => word(WORDS.activityStage, a.status)],
        ["Head", (a) => person(a.head_id)],
        ["Head note", (a) => a.head_note],
        ["HR", (a) => person(a.hr_decided_by)],
        ["HR note", (a) => a.hr_note],
        ["Status", (a) => a.activity_status],
        ["Status note", (a) => a.activity_status_note],
        ["Cancel reason", (a) => a.cancel_reason],
      ], activities),
    ];
  },
};

/** Table -> what the screens call it. */
const TIME_OFF_TABLES = [
  ["sil_leaves", "SIL"],
  ["offset_leaves", "Offset"],
  ["lwop_leaves", "LWOP"],
  ["overtime_requests", "Overtime"],
  ["undertime_requests", "Undertime"],
];

/** The start of the cancel reason meetingRequestService gives a replaced series date. */
export const REPLACED_REASON = "Replaced when the series was changed";

/** A checklist as one line per item, ticked ones marked. */
function checklistText(checklist: any): string | null {
  const items = Array.isArray(checklist) ? checklist : checklist?.items;
  if (!Array.isArray(items) || !items.length) return null;
  return items.map((i: any) => `${i.checked ? "[x]" : "[ ]"} ${i.text ?? ""}`).join("\n");
}

/**
 * One module's file: its sheets, and how many rows each one holds, so the file
 * can be compared with the database. `db` is a Supabase client that may read
 * every row (the service role).
 */
export async function buildYearlyModule(db: any, key: string, year: number) {
  const build = BUILDERS[key];
  if (!build) throw new Error(`No yearly record file called "${key}"`);
  const sheets = await build(db, year);
  return { sheets, counts: Object.fromEntries(sheets.map((s) => [s.sheetName, s.rows.length])) };
}
