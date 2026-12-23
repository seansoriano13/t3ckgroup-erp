/**
 * What commission_sor_view answers (#1904), for each kind of viewer, with made-up rates and shares. The
 * database does the masking (1904-commission-sor-view.test.js); this gives the screens the same shape: a
 * share this viewer may not see has no `amount`, `paid` or `cuts` key at all.
 *
 * A contract of 1,100,000 with 10% VAT and 5% withholding leaves 950,000, and a pool of 3%: 28,500.
 * Sales 40% (11,400): Olga owns it 70% (7,980), Petra directs 20% (2,280), 10% goes to nobody.
 * Operations 35% (9,975): Bruno leads 50% (4,987.50), Kiko and Lena pack 30%, half each (1,496.25), the
 * fund keeps 20% (1,995). HR 25% (7,125): one position that nobody holds.
 */
export const PEOPLE = { olga: "Olga Cruz", petra: "Petra Diaz", bruno: "Bruno Reyes", kiko: "Kiko Santos", lena: "Lena Torres" };
const employee = (id) => ({ id, name: PEOPLE[id] });

const CONTRACT = 1100000;
const POOL = 28500;

const VIEWERS = {
  full: { full: true },
  // Heads Operations.
  bruno: { departments: ["operations"], heads: "operations", people: ["bruno", "kiko", "lena"] },
  kiko: { departments: ["operations"], people: ["kiko"] },
  olga: { departments: ["sales"], people: ["olga"] },
  noShare: {},
};

export const DONE = ["full_collection", "finance_validation", "project_completion", "hr_clearance"];

/** `viewer` is a key of VIEWERS. `cuts` is `{ person: [{ key, amount, … }] }`; `missing` what the SOR still lacks. */
export function sorCommissionView(viewer, { cuts = {}, settled = false, missing = [], canTick = [], ...overrides } = {}) {
  const { full = false, departments = [], heads, people = [] } = VIEWERS[viewer];
  const total = missing.includes("contract_value") ? 0 : POOL;
  const share = (id, amount, rest) => ({
    ...rest,
    employee: employee(id),
    ...((full || people.includes(id)) && { amount, paid: amount - (cuts[id] ?? []).reduce((sum, c) => sum + c.amount, 0), cuts: cuts[id] ?? [] }),
  });
  const department = (key, name, percent, more) => ({
    key,
    name,
    allocationPercent: percent,
    isSales: key === "sales",
    ...((full || departments.includes(key)) && { amount: (total * percent) / 100 }),
    ...(heads === key && { isHead: true }),
    ...more,
  });
  const position = (id, name, percent, amount, open, more) => ({ id, name, allocationPercent: percent, isFund: false, ownSet: false, unattributedPercent: 0, holders: [], ...(open && { amount }), ...more });
  const operations = (total * 35) / 100;
  const sales = (total * 40) / 100;
  const mine = { kiko: operations * 0.15, bruno: operations * 0.5, olga: (sales * 7) / 10 }[viewer];
  const conditions = [...DONE, "management_approval"].map((key) => ({
    key, done: DONE.includes(key) && !missing.includes(key), by: { id: "f", name: "Nora Lim" }, at: "2027-05-20T02:00:00Z", collectedOn: null, canTick: canTick.includes(key), history: [],
  }));
  return {
    opportunityId: "sor-1",
    sor: { sorNo: "SOR-1", projectTitle: "Tents for a camp", clientName: "Sample Camp Club", stage: "Delivery" },
    contractDate: "2027-05-04",
    collectedOn: missing.includes("full_collection") ? null : "2027-08-19",
    schedule: { cycleStart: "2027-04-01", cycleEnd: "2027-09-30", release: { id: "rel-1", kind: "november", year: 2027, status: settled ? "approved" : "draft" }, onRelease: missing.length === 0, paidOutside: false, waiting: [], lateFor: null },
    settled,
    fixed: settled,
    conditions: { opportunityId: "sor-1", eligible: true, ready: missing.length === 0, missing, conditions },
    mine: mine == null ? null : { amount: mine, paid: mine - (cuts[viewer] ?? []).reduce((sum, c) => sum + c.amount, 0), cuts: cuts[viewer] ?? [] },
    split: {
      id: "sor-1",
      fullView: full,
      canOverride: full,
      usesOwnDepartments: false,
      usesOwnHolders: false,
      rateAsOfDate: "2027-05-04",
      rates: { vatPercent: 10, withholdingPercent: 5, poolPercent: 3 },
      ...(full && { contractValue: total ? CONTRACT : 0, commissionableRevenue: total ? 950000 : 0, commissionPool: total, salesShareAmount: sales, unattributedSalesAmount: sales * 0.1 }),
      salesRoleShares: [share("olga", (sales * 7) / 10, { role: "deal_owner", percent: 70 }), share("petra", (sales * 2) / 10, { role: "sales_director", percent: 20 })],
      unattributedSalesPercent: 10,
      departmentShares: [
        department("human_resources", "Human Resources", 25, { positions: [position("p-hr", "HR Lead", 100, (total * 25) / 100, full, { unattributedPercent: 100 })] }),
        department("operations", "Operations", 35, {
          positions: [
            position("p-fund", "Department Reserve Fund", 20, operations * 0.2, full || heads === "operations", { isFund: true }),
            position("p-pack", "Packer", 30, operations * 0.3, full || heads === "operations", {
              holders: [share("kiko", operations * 0.15, { percent: 50 }), share("lena", operations * 0.15, { percent: 50 })],
            }),
            position("p-lead", "Site Lead", 50, operations * 0.5, full || heads === "operations", { holders: [share("bruno", operations * 0.5, { percent: 100 })] }),
          ],
        }),
        department("sales", "Sales", 40),
      ],
    },
    ...overrides,
  };
}

/** Every peso figure in a text, for "no amount shows". */
export const pesosIn = (text) => text.match(/₱[\d,]+\.\d\d/g) ?? [];
