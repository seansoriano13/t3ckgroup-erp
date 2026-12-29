// Shared by scripts/seed-dump.mjs, seed-restore.mjs and seed-snapshot.mjs.

import { readFileSync } from "fs"
import { join } from "path"

// Topological order: a table only follows the tables its foreign keys point
// at, so seed-restore.mjs can insert straight down this list without
// deferring constraints. (Self-references and the sales_flows <-> flow_stages
// pair are cycles; the restore runs with replication role `replica`.)
//
// Issue #199 — this list plus SEED_EXCLUDED_TABLES must cover exactly the
// public tables the migrations build. src/lib/seedCoverage.test.js fails when
// a migration adds a table that is in neither.
export const SEED_TABLES = [
  "app_settings",
  "faq_data",
  "committee_roles",
  "crm_pipeline_stages",
  "crm_lead_sources",
  "commission_departments",
  "commission_positions",
  "commission_rates",
  // What each grade is worth in a KPI Score (#1906); points at nothing.
  "commission_grade_points",
  // The KPI table and the day cuts start (#1908); they point at nothing.
  "commission_kpi_bands",
  "commission_cut_start",
  // What a decided Negligence Case takes off a share (#1910); after commission_departments, which it points at.
  "commission_negligence_rates",
  // The deduction table of the yearly sales target (#1911); points at nothing.
  "commission_sales_target_bands",
  "commission_splits",
  "companies",
  "hr_leave_categories",
  "hr_day_shift_config",
  "employees",
  // HR's holiday list. After employees (created_by).
  "company_holidays",
  // The access engine (#1831): who is in which Access Group. After employees.
  "access_rights",
  "access_groups",
  "access_group_rights",
  "access_group_members",
  "employee_groups",
  "employee_group_members",
  "employee_group_teams",
  "categories",
  "group_task_templates",
  "group_task_template_members",
  "system_updates",
  "chat_read_receipts",
  "sales_custom_templates",
  "chat_user_archives",
  "overtime_requests",
  "undertime_requests",
  "offset_leaves",
  "sil_leaves",
  "lwop_leaves",
  "system_audit_logs",
  "sale_types",
  "sales_flows",
  "flow_stages",
  "flow_edges",
  "stage_conditions",
  "flow_stage_actions",
  "flow_stage_fields",
  "flow_stage_follow_ups",
  // Flow and Stage access settings (#292). After sales_flows and flow_stages,
  // which they point at.
  "flow_access_settings",
  "flow_stage_access",
  // The flow's registration-form customization. After sales_flows, which it
  // points at.
  "flow_form_fields",
  "flow_snapshots",
  // The client records an SOR links to (#1987), before the SORs, and their history after employees.
  "client_companies",
  "client_company_events",
  "sales_opportunities",
  "sor_stage_visits",
  "sor_stage_participants",
  "sales_opportunity_logs",
  "sales_opportunity_items",
  "sales_opportunity_members",
  // Commission set-up per SOR and company (#1613) and the Release Conditions ticked (#1614):
  // percentages, who and when, no amounts. After sales_opportunities, employees and commission_positions.
  "commission_position_holders",
  "commission_sor_departments",
  "commission_change_log",
  "commission_release_conditions",
  // Read-only grants from a note Mention (ADR 0021 amendment). After
  // sales_opportunities and employees, which it points at.
  "sor_mention_viewers",
  "sor_condition_status",
  "sor_stage_field_values",
  // Answers to the flow's custom registration fields. After both tables it
  // points at: sales_opportunities above, flow_form_fields further up.
  "sor_form_values",
  "revenue_activity_logs",
  "tasks",
  "task_activity",
  "committee_tasks",
  "committee_task_members",
  "committee_task_activity",
  "committee_task_logs",
  // Every move of a Due Date (#1906): written by a trigger, which the restore runs without.
  "committee_task_due_moves",
  "committee_task_tags",
  "committee_task_references",
  "task_tags",
  "notifications",
  "sor_inclusions",
  "sor_procurement_requests",
  "sor_purchase_order_links",
  // The types a Purchase Request is filed under (20270115121000). Copied, not
  // left to the migration's two rows, because each request points at its type
  // by id; before purchase_requests.
  "purchase_request_types",
  // Purchase Requests (#303). After sales_opportunities, flow_stage_actions
  // and sor_stage_visits, which the request points at; the rest point at it.
  "purchase_requests",
  "purchase_request_members",
  "purchase_request_items",
  // #582: the winning Offer price per item, after the items it points at.
  "purchase_request_item_prices",
  // The Canvass of a Purchase Request (#967): after the request and its items, which it points at, and
  // in the order each points at the one before.
  "request_canvasses",
  "request_canvass_suppliers",
  "request_canvass_supplier_prices",
  "request_canvass_quotes",
  "request_canvass_quote_prices",
  "request_canvass_winners",
  // #969: the Super Admin unlocks of a Purchased line, after the items they point at.
  "request_canvass_line_unlocks",
  "request_canvass_no_other_supplier",
  // The backup of a line (#1998) and the winners taken off it (#2000). After suppliers, items and employees.
  "request_canvass_backups",
  "request_canvass_cleared_winners",
  "purchase_request_messages",
  // IPAS (#242). After sales_opportunities and employees, which they point at;
  // ipas_sors and ipas_events point at ipas. ipas_options (#244) comes first:
  // the business-edited lists (payment methods, charge kinds, freight services)
  // that ipas.freight_service_id and the payment and charge rows point at. It is
  // seeded rather than left to the migration so a restored IPAS keeps the
  // option ids it was written with.
  "ipas_options",
  "ipas",
  "ipas_sors",
  "ipas_events",
  // The IPAS chat: after ipas and employees, which it points at.
  "ipas_messages",
  // "Worked on since raising" marks (#928): written by a trigger on ipas_events, which the restore
  // runs with triggers off, so the marks are copied with the history they come from.
  "ipas_work_marks",
  "ipas_payments",
  // The proof files of each payment (#1211): point at ipas_payments above and employees.
  "ipas_payment_files",
  // The day each order is expected, and who was already told (#2004).
  "ipas_expected_arrivals",
  "ipas_arrival_notices",
  // Asks for payment (#1188): point at ipas and employees above.
  "ipas_payment_asks",
  "ipas_charges",
  // Documents (#246) point at ipas and at the document_kind options above.
  "ipas_documents",
  // The files of each document (#1153) and the day each IPAS Status step was reached (#1154): facts
  // about the work, pointing at ipas_documents / ipas and employees above.
  "ipas_document_files",
  "ipas_status_steps",
  // Each IPAS's Compliance Requirement kinds and when each was done (#1251): facts about the
  // work, pointing at ipas / ipas_options and employees above.
  "ipas_compliance_requirements",
  // The papers of each Compliance Requirement kind (#1287): facts about the work, pointing at
  // ipas_compliance_requirements and employees above.
  "ipas_compliance_requirement_files",
  // Sign-offs (#247) point at ipas and employees. Seeded with the lists beside
  // them: an approval and who gave it are facts about the work, and the restore
  // runs in replica mode, so the paid-before-approval flags it carries are kept
  // as written rather than recomputed from the rows loaded so far. The
  // signature_version column holds a storage path, never the image.
  "ipas_signoffs",
  "ipas_signer_lists",
  // Who changed those lists (#241): history about employees, no sensitive data.
  "ipas_signer_list_log",
  "odoo_retail_queue",
  // TG03 Transmittals (#251) point at employees, ipas, ipas_options and SORs;
  // the lines, links and stages point at the slip. pms_evidence holds storage
  // paths, never the files.
  "transmittals",
  "transmittal_products",
  "transmittal_references",
  "transmittal_lines",
  "transmittal_ipas",
  "transmittal_sors",
  "transmittal_stages",
  "transmittal_cleared_signatures",
  // A Transmittal's own Chat (#1565).
  "transmittal_messages",
  "pms_handoff_events",
  "pms_evidence",
  // The counts typed on a Transmittal (#2010).
  "transmittal_line_counts",
  // The Repair list (#2011): fed by transmittal_lines; photo rows hold storage paths, never the files.
  "repairs",
  "repair_events",
  "repair_photos",
  // Delivery checks (#2012): photo rows hold storage paths, never the files.
  "delivery_checks",
  "delivery_check_lines",
  "delivery_check_photos",
  "delivery_check_events",
  // Packing List files on a slip (#1535): rows hold storage paths, never the files (same as pms_evidence).
  "transmittal_packing_files",
  // Packing Lists (retired in #1539): the saved rows stay, so the restore still carries them.
  "packing_lists",
  "packing_list_boxes",
  "packing_list_contents",
  // Order Monitoring ageing rules (#262): one number per step, no people in it.
  "order_ageing_rules",
  "order_deadline_setting",
  // Costing Matrix (#266): settings, presets, the cost guide categories (#723) and signer lists first; the matrix
  // points at an SOR, its rows at the matrix, money rows at their row, and
  // decisions, sign-offs and events at the matrix.
  "costing_settings",
  "costing_markup_presets",
  "costing_landed_defaults",
  "costing_cost_categories",
  "costing_signer_lists",
  "costing_matrices",
  "costing_matrix_money",
  "costing_tender_lines",
  "costing_tender_line_prices",
  "costing_components",
  "costing_component_costs",
  "costing_inclusions",
  "costing_cost_rows",
  "costing_bid_decisions",
  "costing_bid_similar_events",
  "costing_bid_still_time",
  "costing_bid_time_steps",
  "costing_signoffs",
  "costing_events",
  "costing_guess_oks",
  "costing_suggestions",
  "currency_rate_currencies",
  "currency_rates",
]

/** Tables the migrations build that the seed deliberately leaves out, each with why. */
export const SEED_EXCLUDED_TABLES = {
  request_canvass_covered_suppliers:
    "The supplier names a covered Canvass holds back (#2000). A seeded Canvass that is covered stays covered; a local stack covers its own.",
  request_canvass_covered_offers:
    "The links and brochures a covered Canvass holds back (#2000).",
  request_canvass_covered_files:
    "The files a covered Canvass holds back (#2000).",
  request_canvass_covered_lines:
    "The history lines a covered Canvass holds back (#2000). They repeat the supplier names.",
  retail_order_lines:
    "The products on Retail Orders (#1988). They point at retail_orders, which the seed leaves out.",
  sor_retention:
    "Who collects the retention money of an SOR (#1986). It follows sales_opportunities, and a local stack names its own.",
  sor_retention_reminders:
    "Which reminders were sent (#1986). A seeded copy would hold back a local reminder.",
  commission_releases:
    "Commission Releases (#1615, #1617): what was paid to real people, with Finance's reference number and proof file. Confidential; a local stack makes its own.",
  commission_release_lines:
    "Release lines (#1615): their fixed copies hold contract values and each person's commission amounts, which are confidential.",
  commission_release_line_payments:
    "Which release line pays which payment of a Warranty Hold (#2028). It points at commission_release_lines, which the seed leaves out.",
  commission_release_adjustments:
    "Commission Adjustments (#1615): penalties and deductions against named people. Confidential, and they follow commission_release_lines, which the seed leaves out.",
  commission_release_events:
    "The history of commission_releases, which the seed leaves out. It carries adjustment percentages, reasons and reference numbers.",
  commission_release_confirmations:
    "Received Confirmations and disputes (#1617): real people's notes about their own money. They follow commission_releases, which the seed leaves out.",
  commission_negligence_cases:
    "Negligence Cases (#1909): faults filed against named people. Only a few people may read one, and its files sit in private storage. A local stack makes its own.",
  commission_negligence_case_people:
    "Who a Negligence Case names and what they answered. It follows commission_negligence_cases, which the seed leaves out.",
  commission_negligence_case_files:
    "The proof and answer files of commission_negligence_cases, which the seed leaves out.",
  commission_negligence_case_events:
    "The history of commission_negligence_cases, which the seed leaves out. It repeats who, the levels and the reasons.",
  commission_negligence_charges:
    "What a case decided after payment takes from someone's next release (#1910): real people's pay. It follows commission_negligence_cases, which the seed leaves out.",
  commission_computations:
    "Commission Computations (#1605): clients, contract values and the names of the people paid. Confidential; a local stack makes its own.",
  commission_computation_events:
    "The history of commission_computations, which the seed leaves out. It repeats their amounts and names.",
  commission_kpi_cycles:
    "Which cycles' KPI Scores are decided, and when people were told (#1907). The migration starts a local stack at its own running cycle.",
  commission_kpi_records:
    "KPI Scores people decided (#1907): real people's scores, questions, answers and reasons. Confidential.",
  commission_kpi_reviews:
    "What people with a KPI Score in the lowest row are paid (#1908): real people's percentages and reasons. Confidential.",
  commission_sales_targets:
    "The company's sales target per year (#1911): a business amount only the full view may see. Confidential.",
  commission_kpi_events:
    "The history of commission_kpi_records, which the seed leaves out. It repeats the same scores and notes.",
  access_log:
    "Access engine (#1831): the history of real changes by real people. A local stack makes its own.",
  access_last_synced:
    "Access engine (#1853): the engine's own note of what it last acted on. It writes it again by itself.",
  access_stamps:
    "Access engine (#1836): only a signal that someone's access just changed. Nothing to copy.",
  accreditations:
    "Supplier Accreditation (#1547): applications belong to real suppliers, and their papers sit in private storage the seed does not copy. A local stack makes its own.",
  accreditation_invites:
    "Supplier Accreditation (#1547): invites carry real suppliers' names and emails. A local stack makes its own.",
  accreditation_invite_tokens:
    "Supplier Accreditation (#1547): the private links themselves. A copy would open a real supplier's application.",
  accreditation_bank_details:
    "Supplier Accreditation (#1547): real bank accounts. Never copied.",
  accreditation_papers:
    "Supplier Accreditation (#1547): belongs to accreditations, which the seed leaves out.",
  accreditation_paper_files:
    "Supplier Accreditation (#1547): belongs to accreditations. The files sit in private storage the seed does not copy.",
  accreditation_events:
    "Supplier Accreditation (#1547): the history of accreditations, which the seed leaves out.",
  accreditation_emails:
    "Supplier Accreditation (#1547): emails queued to real suppliers. A copy could be sent again.",
  accreditation_upload_tickets:
    "Supplier Accreditation (#1547): short-lived upload links. Nothing to copy.",
  accreditation_rate_limits:
    "Supplier Accreditation (#1547): visitors' addresses, kept only to slow down misuse. Nothing to copy.",
  accreditation_certificate_counters:
    "Supplier Accreditation (#1547): the certificate numbers follow the accreditations, which the seed leaves out.",
  accreditation_document_types:
    "Supplier Accreditation (#1547): the starting papers are inserted by the migration itself, so a seed would only replace them with whatever the remote held.",
  accreditation_group_access:
    "Supplier Accreditation (#1547): the starting access is inserted by the migration itself, so a seed would only replace it with whatever the remote held.",
  facility_areas:
    "Facilities (#1854): the starting areas are inserted by the migration itself. Their floors and rooms on a real database are the office's layout, which is private.",
  facility_area_days:
    "Facilities (#1854): what real people cleaned on real days. It follows facility_areas, which the seed leaves out.",
  facility_events:
    "Facilities (#1854): the history of facility_areas, which the seed leaves out.",
  facility_reports:
    "Facilities (#1856): reports about facility_areas, which the seed leaves out.",
  facility_report_people:
    "Facilities (#1856): the people on facility_reports. Their photos sit in private storage the seed does not copy.",
  facility_maps:
    "Facilities (#1816): the layout of the real office. Private. Never copied.",
  facility_jobs:
    "Facilities (#1857): real people's extra jobs. A local stack makes its own.",
  yearly_record_runs:
    "Yearly records made on the source database (#1847). Their files are in that database's private storage, which a local stack does not have.",
  yearly_record_files: "The files of yearly_record_runs, excluded with it.",
  yearly_record_events: "History of yearly_record_runs, excluded with it.",
  yearly_record_pdf_forms: "The PDF counts of yearly_record_runs (#1848), excluded with it.",
  sor_stage_notices:
    "Stage notices (#1401): a record of notices already sent to real people. A local stack makes its own.",
  approval_types:
    "Approval engine (#1508): types and steps are inserted by the migration itself, so a seed would only replace them with whatever the remote held.",
  approval_steps:
    "Approval engine (#1508): steps are inserted by the migration itself, so a seed would only replace them.",
  approvals:
    "Approval engine (#1508): Approvals are filled in from each module's records when a type is switched on, so a seed would copy stale state.",
  approval_answers:
    "Approval engine (#1508): answers belong to real people and are filled in from the module's records. A local stack makes its own.",
  approval_errors:
    "Approval engine (#1508): an operator log of engine faults. Nothing to copy.",
  page_visits:
    "Usage tracker (#1609): page visits belong to real people and real days, are kept 90 days and deleted daily. A local stack records its own.",
  release_reel_comments:
    "Release reels: what real people wrote on a reel. A local stack makes its own.",
  release_reel_saves:
    "Release reels: reels real people saved. A local stack makes its own.",
  release_reel_shares:
    "Release reels: who sent a reel to whom. A local stack makes its own.",
  release_reel_views:
    "Release reels: how real people watched, for the Reels tab. A local stack records its own.",
  release_reel_offers:
    "Release reels: what real people did when the ERP offered a reel. A local stack records its own.",
  meal_break_settings:
    "The default meal-break windows (#759) are inserted by the migration itself, so a seed would only replace them with whatever the remote held.",
  calendar_venues:
    "The two Venues (#619) are inserted by the migration itself, so a seed would only replace them with whatever the remote held.",
  company_forms:
    "The forms the app prints (#1841) are inserted by the migration itself, and the blank files sit in private storage the seed does not copy.",
  company_form_revisions:
    "The earlier revisions of a company form (#1841). Belongs to company_forms, which the seed leaves out.",
  company_form_events:
    "The history of a company form (#1841). Belongs to company_forms, which the seed leaves out.",
  memos:
    "Memos (#1580) are posted by HR to real people and carry a private PDF. A local stack posts its own.",
  memo_versions:
    "The numbered versions of a Memo (#1580). Belongs to memos, which the seed leaves out.",
  memo_version_edits:
    "The edit history of a Memo (#1580). Belongs to memos, which the seed leaves out.",
  memo_acknowledgements:
    "Who acknowledged a Memo (#1580). Belongs to real people and memos, which the seed leaves out.",
  memo_number_counters:
    "The Memo number counters (#1580). Follow the Memos, which the seed leaves out.",
  memo_settings:
    "The Memo settings (#1580) are inserted by the migration itself, so a seed would only replace them with whatever the remote held.",
  meeting_requests:
    "Meeting Requests (#619) are transactional bookings tied to real people and dates. A local stack files its own.",
  meeting_request_participants:
    "Belongs to meeting_requests, which the seed leaves out.",
  request_units:
    "The Unit dropdown list of a Purchasing Request. The migration inserts the nine starting units itself, so a seed would only replace them with whatever the remote held.",
  meeting_request_events:
    "The history of meeting_requests, which the seed leaves out.",
  activity_type_settings:
    "The four Activity types and their rules (#1064). The migration inserts the starting rows itself, so a seed would only replace them with whatever the remote held.",
  activity_general_settings:
    "The one row of Activity rules (#1064). The migration inserts it itself, so a seed would only replace it with whatever the remote held.",
  meeting_request_days:
    "The days of each Activity (#1056). Belongs to meeting_requests, which the seed leaves out.",
  activity_series:
    "The repeat rule of a series of Activities (#1592). Belongs to meeting_requests, which the seed leaves out.",
  activity_templates:
    "People's own saved Activities (#1593). A local stack saves its own.",
  activity_status_words:
    "The Activity Status words people have used. They follow meeting_requests, which the seed leaves out; a local stack builds its own as people set Statuses.",
  costing_tables:
    "The Costing Matrix access registry (#267): which tier reads and which band writes each column. The migrations write every row, so a seed would only replace them with whatever the remote held.",
  costing_column_tiers:
    "The Costing Matrix access registry (#267): which tier reads and which band writes each column. The migrations write every row, so a seed would only replace them with whatever the remote held.",
  costing_column_bands:
    "The Costing Matrix access registry (#267): which tier reads and which band writes each column. The migrations write every row, so a seed would only replace them with whatever the remote held.",
  costing_virtual_columns:
    "The Costing Matrix access registry (#267): which tier reads and which band writes each column. The migrations write every row, so a seed would only replace them with whatever the remote held.",
  opex_reports:
    "OPEX Reports (#1244): Finance's own project money, read from Odoo. A local stack starts its own and never copies a project's spending.",
  opex_report_snapshots:
    "The last Odoo read of an OPEX Report (#1244). Belongs to opex_reports, which the seed leaves out.",
  opex_report_p0s:
    "P0s Finance added to an OPEX Report (#1245). Belongs to opex_reports, which the seed leaves out.",
  opex_typed_costs:
    "Typed costs of an OPEX Report (#1245). Belongs to opex_reports, which the seed leaves out.",
  opex_line_prices:
    "Typed P0 line prices of an OPEX Report (#1245). Belongs to opex_reports, which the seed leaves out.",
  opex_left_out_expenses:
    "Left-out expenses of an OPEX Report (#1245). Belongs to opex_reports, which the seed leaves out.",
  push_subscriptions:
    "Real browser push endpoints and keys. A local stack must never push to a colleague's real device.",
  verification_rate_limits:
    "IP addresses and throttle state for public document verification. Personal data, and meaningless off the server.",
  sor_stock_snapshots:
    "A timestamped Odoo stock reading, not a fact about the deal. A local stack has no Odoo credentials to refresh it against, so a seeded row would go stale the moment it landed.",
  retail_orders:
    "Marketplace orders synced from Odoo by odoo-sor-sync, carrying individual buyers' names. A local stack has no Odoo credentials to re-sync it, and unlike odoo_retail_queue no sanitizer covers it yet.",
  bug_reports:
    "Reports point at files in the remote environment's private bug-reports bucket, which a local stack cannot read, and carry each sender's browser details. Send a fresh one locally with the bug button.",
  bug_report_notes:
    "The thread on a Bug Report, and bug_reports itself is not seeded, so there is nothing for a note to hang on.",
  ipas_bank_details:
    "Suppliers' bank account numbers (#245). Narrow read policy by design (Purchasing, Finance, Super Admins and the section 1 and 3 approvers), and a local stack or a colleague's seed has no business carrying real account numbers. Type fresh ones locally on an IPAS.",
  ipas_account_checks:
    "Checks of suppliers' bank accounts (#2003), holding the account number. Same reason as ipas_bank_details: no real numbers in a local stack or a seed.",
  ipas_paper_checks:
    "Supplier paper check links (#2007): the hashes of live links to outsiders and our values as sent. Make a fresh link locally.",
  ipas_paper_check_answers:
    "Supplier paper check answers (#2007): belongs to ipas_paper_checks, which the seed leaves out.",
  ipas_paper_check_limits:
    "The paper check's brake (#2007): visitors' addresses, kept only to slow down misuse. Nothing to copy.",
  supplier_name_links:
    "Supplier page (#1996): typed supplier names linked to real Odoo suppliers. A local stack makes its own.",
  transmittal_settings:
    "The blind count switch (#2010): one row the migration inserts itself, like ipas_file_rules.",
  ipas_file_rules:
    "The two file switches on IPAS (#959): one row the migration inserts itself, so a seed would only replace it with whatever the remote held.",
  sor_action_runs:
    "A fire-once ledger derived from Stage Actions actually firing (issue #204), not a fact to seed — a local stack regenerates it the first time a seeded deal moves through a Flow Stage.",
  transmittal_pending_notices:
    "Notices held for the 15 second quick-undo window after a Transmittal signature (#935), then sent or cancelled. Short-lived queue state, not a fact to seed — a local stack fills it the first time someone signs.",
}

export const DEFAULT_LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"

/** Parses .env.local by hand — these scripts run standalone via `node`, without Vite's env loading. */
export function loadDotEnvLocal(repoRoot) {
  const env = {}
  try {
    for (const line of readFileSync(join(repoRoot, ".env.local"), "utf8").split("\n")) {
      if (!line || line.startsWith("#")) continue
      const i = line.indexOf("=")
      if (i < 0) continue
      env[line.slice(0, i).trim()] = line
        .slice(i + 1)
        .trim()
        .replace(/^"|"$/g, "")
    }
  } catch {
    // .env.local is optional for scripts that have their own defaults (seed-restore's
    // local-db URL and test password); seed-dump's STAGING_DB_URL check reports its own error.
  }
  return env
}

/**
 * A staging test-login password, from .env.local or the environment. Never written in the repo: the
 * repo is public, and staging holds copies of real records. Twelve characters at least.
 *   MOCK_STAGING_PASSWORD   the mock employees, <login>@staging (seed-mock-employees.mjs)
 *   DEMO_STAGING_PASSWORD   the Purchasing demo cast, <name>@demo (demo-purchasing-setup.mjs)
 */
export function stagingPassword(env, name) {
  const value = env[name] ?? process.env[name]
  if (!value || value.length < 12) {
    throw new Error(`${name} is not set in .env.local (or is shorter than 12 characters). Ask Sean for it.`)
  }
  return value
}

// Plain sequences behind the document numbers (PR_0001, CNV_0001, PKL_001,
// TG03-1). The restore inserts rows with their numbers already set, so the
// sequences stay at 1 and the first new row collides (issue #794).
export const NUMBER_SEQUENCES = [
  { sequence: "purchase_request_number_seq", table: "purchase_requests", column: "pr_number" },
  { sequence: "sor_canvass_number_seq", table: "request_canvasses", column: "number" },
  { sequence: "packing_list_number_seq", table: "packing_lists", column: "number" },
  { sequence: "transmittal_number_seq", table: "transmittals", column: "number" },
]

// SQL that moves a number sequence to the highest number used in its table.
// An empty table (or one with no digits) leaves the next number at 1.
export function numberSequenceResyncSql({ sequence, table, column }) {
  return `select setval('public.${sequence}',
    coalesce((select max(substring("${column}" from '[0-9]+$')::bigint) from public."${table}"), 1),
    exists (select 1 from public."${table}" where "${column}" ~ '[0-9]+$'))`
}
