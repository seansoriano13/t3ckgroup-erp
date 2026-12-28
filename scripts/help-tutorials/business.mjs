/**
 * Made-up business for the tutorials about sales, purchasing and commission: a Sales Flow with five deals, an S0
 * Evaluation, a request with its canvass, two orders and a slip, and commission. Every name, price and rate is
 * invented. Each function empties what it fills first, and runs on the LOCAL database only.
 */
import { db } from "../release-reels/cast.mjs"
import { at, pdf, people as ids, upload } from "./seed.mjs"
export const date = (days) => at(days).slice(0, 10)
const day = at
const STAGES = [
  ["reg", "Registered", "blue"],
  ["cost", "S0 Evaluation", "violet"],
  ["bid", "Bid Submitted", "amber"],
  ["won", "Awarded", "green"],
  ["del", "Delivery", "teal"],
  ["done", "Completed", "jade", "won"],
  ["lost", "Lost", "red", "lost"],
]
const EDGES = [
  ["reg", "cost"],
  ["cost", "reg"],
  ["cost", "bid"],
  ["bid", "cost"],
  ["bid", "won"],
  ["bid", "lost"],
  ["won", "del"],
  ["del", "done"],
  ["reg", "lost"],
  ["cost", "lost"],
]
export const wipeSales = async (c) => {
  await c.query("begin")
  await c.query("set local session_replication_role = replica")
  for (const { tablename: t } of (
    await c.query(
      "select tablename from pg_tables where schemaname='public' and (tablename like 'sor\\_%' or tablename like 'sales\\_opportunit%' or tablename like 'costing\\_events' or tablename in ('costing_matrices','costing_matrix_money','costing_components','costing_component_costs','costing_cost_rows','costing_signoffs','costing_tender_lines','costing_tender_line_prices','costing_bid_decisions','costing_inclusions','flow_stages','flow_edges','flow_stage_actions','flow_stage_fields','flow_stage_follow_ups','flow_stage_access','flow_access_settings','stage_conditions','flow_snapshots','sales_flows','committee_tasks','committee_task_members','committee_task_activity','committee_task_references','committee_task_logs'))",
    )
  ).rows)
    await c.query(`delete from public.${t}`)
  await c.query("delete from sale_types where name = 'Client Project'")
  await c.query("delete from approvals where type_key ~ 'bid|cost|group|committee'")
  await c.query("commit")
}
export const sales = (o = {}) =>
  db(async (c) => {
    await wipeSales(c)
    const P = await ids(c)
    await c.query("begin")
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    for (const [v, l] of [
      ["REFERRAL", "Referral"],
      ["WEBSITE", "Website"],
      ["WALK_IN", "Walk-in"],
    ])
      await c.query("insert into crm_lead_sources (value,label) values ($1,$2) on conflict do nothing", [v, l])
    for (const [i, [k, l, f]] of [
      ["PROPOSAL_SUBMITTED", "Proposal submitted", "is_default"],
      ["NEGOTIATION", "Negotiation", "is_itb_gate"],
      ["CONTRACT_SIGNED", "Contract signed", "is_anchor"],
      ["WON", "Won", "is_won"],
      ["LOST", "Lost", "is_lost"],
    ].entries())
      await c.query(`insert into crm_pipeline_stages (code,label,sort_order,is_system,${f}) values ($1,$2,$3,true,true) on conflict do nothing`, [k, l, i * 10])
    const st = (await c.query("insert into sale_types (name, created_by) values ('Client Project', $1) returning id", [P.ivy])).rows[0].id,
      fl = (await c.query("insert into sales_flows (sale_type_id, state) values ($1,'draft') returning id", [st])).rows[0].id,
      S = {}
    for (const [i, [k, n, col, end]] of STAGES.entries())
      S[k] = (
        await c.query(
          "insert into flow_stages (flow_id,name,sort_order,is_terminal,terminal_outcome,pos_x,pos_y,color,buying_opens_here,notify_on_enter) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id",
          [
            fl,
            n,
            i * 10,
            !!end,
            end ?? null,
            i * 260,
            end === "lost" ? 160 : 0,
            col,
            k === "won",
            JSON.stringify(k === "won" ? [{ type: "team", team: "PURCHASING" }] : []),
          ],
        )
      ).rows[0].id
    for (const [a, b] of EDGES) await c.query("insert into flow_edges (flow_id,from_stage_id,to_stage_id) values ($1,$2,$3)", [fl, S[a], S[b]])
    await c.query("update sales_flows set won_stage_id=$1, award_stage_id=$1 where id=$2", [S.won, fl])
    const act = (s, kind, cfg, n = 0) =>
        c.query("insert into flow_stage_actions (stage_id,kind,config,sort_order) values ($1,$2,$3,$4)", [S[s], kind, JSON.stringify(cfg), n]),
      cond = (s, kind, label, req, cfg = {}, n = 0) =>
        c.query("insert into stage_conditions (stage_id,kind,label,is_required,sort_order,config) values ($1,$2,$3,$4,$5,$6)", [
          S[s],
          kind,
          label,
          req,
          n,
          JSON.stringify(cfg),
        ])
    await act("cost", "open_costing_matrix", { confirmMode: "confirm", decider: [{ type: "role", role: "deal_owner" }], access: { until: "terminal" } })
    await act("won", "create_group_task", {
      title: "Prepare the delivery: {{project_title}}",
      description: "Get the items ready and set the delivery date.",
      dueDateOffsetDays: "5",
      createdBy: P.hugo,
      confirmMode: "confirm",
      decider: [{ type: "role", role: "deal_owner" }],
      members: [
        { employeeId: P.dan, role: "HELPER", customRole: "", checklist: null, taskDescription: "Order the items" },
        { employeeId: P.ben, role: "HELPER", customRole: "", checklist: null, taskDescription: "Pack and deliver" },
      ],
      access: { until: "terminal" },
    })
    await cond("reg", "tickbox", "Client asked for a quotation", false)
    await cond("bid", "tickbox", "Bid papers complete", false)
    if (o.compliance) await cond("cost", "costing_compliance_answered", "Compliance Requirements answered", false, {}, 1)
    const snap = (
      await c.query(
        `insert into flow_snapshots (flow_id, version, created_by, note, snapshot_data) select $1, 1, $2, 'First version', jsonb_build_object(
    'stages', coalesce((select jsonb_agg(to_jsonb(x) order by x.sort_order) from flow_stages x where x.flow_id=$1),'[]'), 'edges', coalesce((select jsonb_agg(to_jsonb(x)) from flow_edges x where x.flow_id=$1),'[]'),
    'actions', coalesce((select jsonb_agg(to_jsonb(x)) from flow_stage_actions x join flow_stages s on s.id=x.stage_id where s.flow_id=$1),'[]'), 'conditions', coalesce((select jsonb_agg(to_jsonb(x)) from stage_conditions x join flow_stages s on s.id=x.stage_id where s.flow_id=$1),'[]'),
    'stageFields','[]'::jsonb,'formFields','[]'::jsonb,'followUps','[]'::jsonb,'access', jsonb_build_object('flow',null,'stages','[]'::jsonb),'wonStageId',(select won_stage_id from sales_flows where id=$1),'saleTypeId',$3::uuid) returning id`,
        [fl, P.ivy, st],
      )
    ).rows[0].id
    const D = [
        [
          "harbor",
          "Sample Harbor",
          "Rescue kit for the pier",
          "reg",
          480000,
          20,
          "S90101",
          [
            ["Full body harness", "pc", 12, 9500],
            ["Rescue rope 50 m", "roll", 6, 21000],
          ],
        ],
        [
          "clinic",
          "Sample Clinic",
          "First aid room set-up",
          "bid",
          260000,
          12,
          "S90102",
          [
            ["First aid cabinet", "set", 4, 38000],
            ["Stretcher", "pc", 4, 27000],
          ],
        ],
        [
          "tower",
          "Sample Tower",
          "Fall protection for the roof",
          "won",
          720000,
          -4,
          "S90103",
          [
            ["Full body harness", "pc", 30, 9500],
            ["Anchor point", "pc", 40, 7800],
            ["Safety helmet", "pc", 30, 4100],
          ],
        ],
        ["school", "Sample School", "Emergency lights", "del", 150000, -20, "S90104", [["Emergency light", "pc", 50, 3000]]],
        ["resort", "Sample Resort", "Pool rescue tubes", "reg", 90000, 30, null, [["Rescue tube", "pc", 10, 9000]]],
      ],
      R = { S, st, P, stage: S }
    for (const [k, client, title, stage, val, award, ref, items] of D) {
      const id = (
        await c.query(
          `insert into sales_opportunities (registration_date, registered_at, registered_by, lead_source, client_name, contact_person, project_title, project_type, expected_value, expected_award_date, deal_owner_id, sales_director_id, status, sales_reference, sale_type_id, flow_stage_id, flow_snapshot_id, date_of_award, date_of_delivery)
      values ($1, now(), $2, 'REFERRAL', $3, 'Sample Contact', $4, 'SSP', $5, $6, $2, $7, 'PROPOSAL_SUBMITTED', $8, $9, $10, $11, $12, $13) returning id`,
          [
            date(-25),
            P.ana,
            client,
            title,
            val,
            date(award),
            P.hugo,
            ref,
            st,
            S.reg,
            snap,
            ["won", "del"].includes(stage) ? date(award) : null,
            k === "tower" ? date(o.towerDelivery ?? 5) : k === "school" ? date(3) : null,
          ],
        )
      ).rows[0].id
      R[k] = id
      for (const [i, [n, u, q, p]] of items.entries())
        await c.query("insert into sales_opportunity_items (opportunity_id,product_name,unit,quantity,unit_price,sort_order) values ($1,$2,$3,$4,$5,$6)", [
          id,
          n,
          u,
          q,
          p,
          i,
        ])
      const path = { reg: [], bid: ["cost", "bid"], won: ["cost", "bid", "won"], del: ["cost", "bid", "won", "del"] }[stage]
      for (const s of path) await c.query("update sales_opportunities set flow_stage_id=$1 where id=$2", [S[s], id])
    }
    if (o.groups !== false)
      for (const [t, by, due, stt, mem] of [
        [
          "Year-end stock count",
          "cara",
          4,
          "IN PROGRESS",
          [
            ["ben", "Count the shelves"],
            ["ana", "Check the demo units"],
            ["dan", "Match with the orders"],
          ],
        ],
        [
          "Prepare the client day",
          "hugo",
          1,
          "IN PROGRESS",
          [
            ["ana", "Invite the clients"],
            ["ben", "Set up the booth"],
          ],
        ],
        ["Update the product photos", "hugo", -1, "IN PROGRESS", [["ana", "Pick the photos"]]],
      ]) {
        const g = (
          await c.query("insert into committee_tasks (title,description,created_by,due_date,status,start_date) values ($1,$2,$3,$4,$5,$6) returning id", [
            t,
            "A sample group task.",
            P[by],
            day(due, 17),
            "ACTIVE",
            date(-3),
          ])
        ).rows[0].id
        R[t] = g
        for (const [w, d] of mem)
          await c.query("insert into committee_task_members (committee_task_id,employee_id,task_description,role) values ($1,$2,$3,$4)", [g, P[w], d, "HELPER"])
      }
    await c.query("commit")
    await c.query("delete from notifications")
    return R
  })

export const guides = (c) =>
  c
    .query(
      `update costing_cost_categories set low_pct=v.l, high_pct=v.h from (values ('products',55,65),('labor',5,9),('logistics',4,8),('equipment',2,4),('permits',1,3),('overhead',3,5),('profit',10,20)) v(k,l,h) where key=v.k; update costing_settings set tax_rate=.05, retention_rate=.02, itr_rate=.05, itr_allowance=100000, go_line_percent=15`,
    )
    .catch((e) => c.query("select 1").then(() => console.log("guides", e.message)))
export const cost = (client = "Sample Harbor", o = {}) =>
  db(async (c) => {
    const P = await ids(c)
    await guides(c)
    const s = (await c.query("select id from sales_opportunities where client_name=$1", [client])).rows[0].id
    let m = (await c.query("select id from costing_matrices where opportunity_id=$1", [s])).rows[0]
    m ??= (await c.query("insert into costing_matrices (opportunity_id, sales_incharge_id) values ($1,$2) returning id", [s, P.ana])).rows[0]
    await c.query("update costing_matrices set purchasing_incharge_id=$2 where id=$1", [m.id, P.dan])
    const items = (
      await c.query("select id, product_name n, unit u, quantity q, unit_price p from sales_opportunity_items where opportunity_id=$1 order by sort_order", [s])
    ).rows
    await c.query("delete from costing_tender_lines where matrix_id=$1", [m.id])
    for (const [i, x] of items.entries()) {
      const t = (
        await c.query(
          "insert into costing_tender_lines (matrix_id,position,tender_specification,unit,quantity,created_by,sor_item_id) values ($1,$2,$3,$4,$5,$6,$7) returning id",
          [m.id, i + 1, x.n, x.u, x.q, P.ana, x.id],
        )
      ).rows[0].id
      await c.query(
        "insert into costing_tender_line_prices (tender_line_id,abc_unit,final_offer_unit) values ($1,$2,$3) on conflict (tender_line_id) do update set abc_unit=excluded.abc_unit, final_offer_unit=excluded.final_offer_unit",
        [t, Math.round(x.p * 1.1), x.p],
      )
      const k = (
        await c.query("insert into costing_components (tender_line_id,position,name,quantity,unit,brand) values ($1,1,$2,$3,$4,'Sample') returning id", [
          t,
          x.n,
          x.q,
          x.u,
        ])
      ).rows[0].id
      await c.query(
        "insert into costing_component_costs (component_id,acquire_unit,final_acquire_unit) values ($1,$2,$3) on conflict (component_id) do update set acquire_unit=excluded.acquire_unit, final_acquire_unit=excluded.final_acquire_unit",
        [k, Math.round(x.p * 0.42), Math.round(x.p * 0.42)],
      )
    }
    return m.id
  })

export const DEPTS = [
  ["sales", "Sales", 25, []],
  [
    "operations",
    "Operations",
    20,
    [
      ["Operations Manager", 40, "cara"],
      ["Warehouse", 30, "ben"],
      ["Purchasing", 30, "dan"],
    ],
  ],
  [
    "administration",
    "Administration",
    30,
    [
      ["Administrator", 50, "finn"],
      ["Office Assistant", 50, "gina"],
    ],
  ],
  ["finance", "Finance & Accounting", 25, [["Accountant", 100, "ella"]]],
]
export const commission = async () => {
  const S = await sales(),
    P = S.P
  await db(async (c) => {
    const q = (s, p) => c.query(s, p).then((r) => r.rows)
    await c.query("begin")
    await c.query("set local session_replication_role = replica")
    for (const t of [
      "commission_negligence_charges",
      "commission_negligence_case_events",
      "commission_negligence_case_files",
      "commission_negligence_case_people",
      "commission_negligence_cases",
      "commission_kpi_events",
      "commission_kpi_reviews",
      "commission_kpi_records",
      "commission_kpi_cycles",
      "commission_kpi_bands",
      "commission_grade_points",
      "commission_negligence_rates",
      "commission_sales_target_bands",
      "commission_sales_targets",
      "commission_release_confirmations",
      "commission_release_events",
      "commission_release_adjustments",
      "commission_release_lines",
      "commission_releases",
      "commission_release_conditions",
      "commission_computation_events",
      "commission_computations",
      "commission_position_holders",
      "commission_positions",
      "commission_departments",
      "commission_splits",
      "commission_rates",
      "commission_change_log",
      "commission_sor_departments",
    ])
      await c.query("delete from " + t)
    await c.query("delete from approval_answers where approval_id in (select id from approvals where type_key in ('commission_line','commission_release'))")
    await c.query("delete from approvals where type_key in ('commission_line','commission_release')")
    // Only Regular people are paid from a release
    await q("update employees set employment_status='Regular' where email like '%@demo.local'")
    for (const [t, p] of [
      ["VAT", 12],
      ["WITHHOLDING", 2],
      ["POOL", 10],
    ])
      await q("insert into commission_rates (rate_type,percent,effective_from) values ($1,$2,'2026-01-01')", [t, p])
    for (const [k, n, pc, pos] of DEPTS) {
      const d = (await q("insert into commission_departments (key,name,allocation_percent) values ($1,$2,$3) returning id", [k, n, pc]))[0].id
      for (const [pn, pp, who] of pos) {
        const x = (await q("insert into commission_positions (department_id,name,allocation_percent) values ($1,$2,$3) returning id", [d, pn, pp]))[0].id
        if (who !== "gina") await q("insert into commission_position_holders (position_id,employee_id) values ($1,$2)", [x, P[who]])
      }
    }
    for (const [t, r, p] of [
      ["SSP", "deal_owner", 50],
      ["SSP", "sales_director", 50],
      ["CP", "deal_owner", 60],
      ["CP", "supporting_salesperson", 20],
      ["CP", "sales_director", 20],
      ["STRATEGIC", "deal_owner", 60],
      ["STRATEGIC", "supporting_salesperson", 20],
      ["STRATEGIC", "sales_director", 20],
    ])
      await q("insert into commission_splits (project_type,share_role,percent) values ($1,$2,$3)", [t, r, p])
    const W = [
      ["tower", -45, "won"],
      ["school", -30, "del"],
      ["clinic", -12, "won"],
    ]
    for (const [k, d, s] of W)
      await q("update sales_opportunities set status='WON', contract_date=$2, flow_stage_id=$3, date_of_award=$2 where id=$1", [S[k], date(d), S.stage[s]])
    await c.query("commit")
    await q("delete from ipas_signer_lists where list_key in ('commission_management','commission_final_approvers')")
    await q("insert into ipas_signer_lists (list_key,employee_id) values ('commission_management',$1)", [P.ivy])
    // The two who both approve every release
    await q("insert into ipas_signer_lists (list_key,employee_id,place) values ('commission_final_approvers',$1,1),('commission_final_approvers',$2,2)", [P.hugo, P.cara])
  })
  return S
}

export const wipeBuying = (c) =>
  c.query(
    `begin; set local session_replication_role = replica; ${["ipas", "ipas_payments", "ipas_payment_asks", "ipas_payment_files", "ipas_charges", "ipas_sors", "ipas_signoffs", "ipas_events", "ipas_messages", "ipas_documents", "ipas_document_files", "ipas_compliance_requirements", "ipas_compliance_requirement_files", "ipas_work_marks", "purchase_requests", "purchase_request_items", "purchase_request_item_prices", "purchase_request_members", "purchase_request_messages", "request_canvasses", "request_canvass_suppliers", "request_canvass_quotes", "request_canvass_quote_prices", "request_canvass_supplier_prices", "request_canvass_winners", "request_canvass_line_unlocks", "transmittals", "transmittal_lines", "transmittal_ipas", "transmittal_sors", "transmittal_messages", "transmittal_stages", "transmittal_packing_files", "transmittal_products", "transmittal_references", "transmittal_pending_notices"].map((t) => `delete from ${t};`).join(" ")} delete from approval_answers where approval_id in (select id from approvals where type_key ~ 'ipas|request|transmittal'); delete from approvals where type_key ~ 'ipas|request|transmittal'; commit`,
  )
export const buying = async () => {
  await db(wipeBuying)
  const S = await sales(),
    P = S.P,
    u = {}
  for (const f of ["Quotation North Supply", "Quotation Bay Trading", "Quotation Hill Safety", "Packing list"])
    u[f] = (await upload("dan", "attachments", `${f}.pdf`, "application/pdf", pdf(f, "Sample only"))).url
  return db(async (c) => {
    const q = async (s, p) => (await c.query(s, p)).rows
    await c.query("update purchase_request_types set active=true")
    for (const [k, l, n] of [
      ["office", "Office supplies", 30],
      ["repairs", "Repairs", 40],
    ])
      await q(
        "insert into purchase_request_types (key,label,sort) select null,$1::text,$2::int where not exists (select 1 from purchase_request_types where label=$1::text)",
        [l, n],
      )
    await q("delete from ipas_signer_lists")
    for (const [k, w] of Object.entries({
      s1_approved: ["cara", "ivy"],
      s3_approved: ["cara", "ivy"],
      s6_approved: ["cara", "ivy"],
      s7_received: ["ella"],
      s7_noted: ["ella"],
      s7_checked: ["ella"],
      s7_approved: ["cara"],
      logistics_signed: ["ben"],
      payers: ["ella"],
      request_approvers: ["cara"],
      transmittal_warehouse: ["ben"],
      transmittal_technical: ["leo"],
      transmittal_logistics: ["ben"],
      transmittal_check_by: ["cara"],
      accreditation_approvers: ["cara"],
      commission_management: ["ivy"],
    }))
      for (const x of w) await q("insert into ipas_signer_lists (list_key,employee_id) values ($1,$2)", [k, P[x]])
    const pr = (
      await q(
        "insert into purchase_requests (opportunity_id,buyer_id,created_by,access_until,requesters,title) values ($1,$2,$3,'terminal','[]',null) returning *",
        [S.tower, P.dan, P.ana],
      )
    )[0]
    for (const [w, side] of [
      ["ana", "requester"],
      ["dan", "purchasing"],
    ])
      await q("insert into purchase_request_members (request_id,employee_id,side,added_by) values ($1,$2,$3,$2) on conflict do nothing", [pr.id, P[w], side])
    const items = await q("select * from purchase_request_items where request_id=$1 order by created_at,name", [pr.id])
    const cv = (
      await q("insert into request_canvasses (request_id,number,canvasser_id,created_by) values ($1,'CNV-9001',$2,$2) returning id", [pr.id, P.dan])
    )[0].id
    let n = 0
    for (const [sup, f, pr1] of [
      ["North Supply (sample)", "Quotation North Supply", { "Full body harness": 6200, "Anchor point": 5100, "Safety helmet": 2300 }],
      ["Bay Trading (sample)", "Quotation Bay Trading", { "Full body harness": 6900, "Anchor point": 5400, "Safety helmet": 2150 }],
      ["Hill Safety (sample)", "Quotation Hill Safety", { "Full body harness": 7300, "Anchor point": 5000, "Safety helmet": 2600 }],
    ]) {
      const s = (
        await q(
          "insert into request_canvass_suppliers (canvass_id,supplier_name,currency,valid_until,lead_time,sort_order,created_by) values ($1,$2,'PHP',$3,'2 weeks',$4,$5) returning id",
          [cv, sup, date(20), n++, P.dan],
        )
      )[0].id
      for (const it of items) {
        const qq = (
          await q("insert into request_canvass_quotes (canvass_id,supplier_id,item_id,brand,brochure,created_by) values ($1,$2,$3,$4,$5,$6) returning id", [
            cv,
            s,
            it.id,
            "Sample",
            JSON.stringify(
              it.name === "Full body harness"
                ? [{ url: `https://res.cloudinary.com/sample/image/upload/v1700000000/${f.replace(/ /g, "_")}.pdf`, name: f + ".pdf", type: "application/pdf" }]
                : [],
            ),
            P.dan,
          ])
        )[0].id
        await q(
          "insert into request_canvass_quote_prices (quote_id,unit_price) values ($1,$2) on conflict (quote_id) do update set unit_price=excluded.unit_price",
          [qq, pr1[it.name] ?? 1000],
        )
      }
    }
    const opt = async (l, x) => (await q("select id from ipas_options where list=$1 and label=$2", [l, x]))[0]?.id
    const mk = async (po, src, sup, cur, lines, o) => {
      const L = lines.map(([n, qty, pr], i) => ({
          line_id: o.base + i,
          product_id: o.base + 100 + i,
          name: n,
          quantity: qty,
          unit: "pc",
          price_unit: pr,
          price_subtotal: qty * pr,
          taxes: [],
          analytic: [],
          brand: "Sample",
          received: 0,
        })),
        un = L.reduce((a, l) => a + l.price_subtotal, 0)
      const ip = (
        await q(
          `insert into ipas (po_number,odoo_po_id,priority,source,purpose,odoo_copy,state,created_by,freight_service_id,landed_cost_split,pi_qt_amount,remarks) values ($1,$2,'high',$3,'project',$4,'open',$5,$6,'value',$7,null) returning *`,
          [
            po,
            o.base,
            src,
            JSON.stringify({
              supplier: { id: o.base, name: sup, contact: "sales@sample.example" },
              po: {
                id: o.base,
                name: po,
                state: "purchase",
                currency: cur,
                partner_ref: "PI-" + po,
                origin: "S90103",
                company: "T3CK GROUP",
                amount_untaxed: un,
                amount_tax: 0,
                amount_total: un,
                date_order: date(-3),
              },
              lines: L,
              receipts: { status: "pending", done: 0, total: 1 },
              bills: { count: 0, draft: 0 },
            }),
            P.dan,
            src === "import" ? await opt("freight_service", "DHL") : null,
            un,
          ],
        )
      )[0]
      await q("insert into ipas_sors (ipas_id,opportunity_id) values ($1,$2)", [ip.id, S.tower])
      return ip
    }
    await q("delete from currency_rates")
    for (const k of [0, -1, -2, -3, -4]) await q("insert into currency_rates (currency,rate_date,php_per_unit,source) values ('USD',$1,50,'sample')", [date(k)])
    const a = await mk(
        "P90501",
        "import",
        "North Supply (sample)",
        "USD",
        [
          ["Full body harness", 30, 80],
          ["Anchor point", 40, 60],
        ],
        { base: 9100 },
      ),
      b = await mk("P90502", "local", "Bay Trading (sample)", "PHP", [["Safety helmet", 30, 2150]], { base: 9200 })
    await q("insert into ipas_payment_asks (ipas_id,amount,purpose,asked_by,priority) values ($1,2400,'down_payment',$2,'very_high')", [a.id, P.dan])
    await q(
      "insert into ipas_payment_asks (ipas_id,amount,purpose,asked_by,priority,charge_kind_id,currency) values ($1,12000,'charge',$2,'medium',$3,'PHP')",
      [a.id, P.dan, await opt("charge_kind", "Duties & Taxes")],
    )
    // an earlier slip for the helmets: 30 were expected, 25 arrived
    await c.query("begin")
    await c.query("set local session_replication_role = replica")
    const t = (
      await q(
        "insert into transmittals (number,origin,check_warehouse,check_technical,priority,entity,state,prepared_by,prepared_on,submitted_at,closed_at,check_by_first_id,check_by_first_at,check_by_second_id,check_by_second_at) values ('TG03-1','purchasing',true,false,'high','T3CK GROUP','closed',$1,now()-interval '2 day',now()-interval '2 day',now()-interval '1 day',$2,now(),$3,now()) returning id",
        [P.dan, P.cara, P.ivy],
      )
    )[0].id
    await q(
      "insert into transmittal_lines (transmittal_id,position,kind,ipas_id,odoo_po_line_id,description,quantity,unit,opportunity_id,wh_in_charge_id,wh_rating,quantity_received) values ($1,1,'po_line',$2,9200,'Safety helmet',30,'pc',$3,$4,'gc',25)",
      [t, b.id, S.tower, P.ben],
    )
    await q("insert into transmittal_ipas (transmittal_id,ipas_id) values ($1,$2)", [t, b.id])
    await q("insert into transmittal_sors (transmittal_id,opportunity_id) values ($1,$2)", [t, S.tower]).catch((e) => console.log(e.message))
    await c.query("commit")
    return { ...S, pr: pr.id, items, cv, a, b, u }
  })
}
