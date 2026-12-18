import { describe, expect, it } from "vitest";
import {
  assertPercentagesInRange,
  assertPercentagesSumTo100,
  calculateCommissionableRevenue,
  calculateCommissionBreakdown,
  calculateCommissionPool,
  deriveProjectType,
  resolveEffectiveRatesFromList,
  resolveOptionalRateFromList,
  aggregateOpportunityCommissions,
  splitByDepartment,
  splitByPosition,
  splitSalesShareForRoles,
} from "./commission";

const DEPARTMENTS = [
  { name: "Sales", allocationPercent: 50 },
  { name: "Operations", allocationPercent: 25 },
  { name: "Administration", allocationPercent: 15 },
  { name: "Human Resources", allocationPercent: 5 },
  { name: "Finance & Accounting", allocationPercent: 5 },
];

describe("calculateCommissionableRevenue", () => {
  it("divides out VAT, then applies withholding to the VAT-exclusive amount", () => {
    // 1,000,000 / 1.12 = 892,857.142857... (VAT-exclusive)
    // 892,857.142857... * 0.92 = 821,428.571428... (after withholding)
    const revenue = calculateCommissionableRevenue(1_000_000, {
      vatPercent: 12,
      withholdingPercent: 8,
    });

    expect(revenue).toBeCloseTo(821_428.57, 2);
  });

  it("returns the full contract value when VAT and withholding are both zero", () => {
    const revenue = calculateCommissionableRevenue(500_000, {
      vatPercent: 0,
      withholdingPercent: 0,
    });

    expect(revenue).toBeCloseTo(500_000, 2);
  });

  // Issue #42: Retention as a dated rate on the existing deduction math.
  it("applies Retention on top of VAT and Withholding when given a rate", () => {
    // 892,857.142857... (VAT-exclusive) * 0.92 (withholding) = 821,428.571428...
    // 821,428.571428... * 0.99 (1% retention) = 813,214.285714...
    const revenue = calculateCommissionableRevenue(1_000_000, {
      vatPercent: 12,
      withholdingPercent: 8,
      retentionPercent: 1,
    });

    expect(revenue).toBeCloseTo(813_214.29, 2);
  });

  it("leaves Commissionable Revenue unchanged when no Retention rate is configured", () => {
    const withoutRetentionTerm = calculateCommissionableRevenue(1_000_000, {
      vatPercent: 12,
      withholdingPercent: 8,
    });
    const withZeroRetention = calculateCommissionableRevenue(1_000_000, {
      vatPercent: 12,
      withholdingPercent: 8,
      retentionPercent: 0,
    });

    expect(withoutRetentionTerm).toBeCloseTo(821_428.57, 2);
    expect(withZeroRetention).toBe(withoutRetentionTerm);
  });
});

describe("calculateCommissionPool", () => {
  it("takes a percentage of Commissionable Revenue", () => {
    expect(calculateCommissionPool(821_428.57, 1)).toBeCloseTo(8_214.29, 2);
  });
});

describe("assertPercentagesSumTo100", () => {
  it("does not throw when percentages sum to exactly 100", () => {
    expect(() => assertPercentagesSumTo100([50, 25, 15, 5, 5])).not.toThrow();
  });

  it("tolerates tiny rounding error", () => {
    expect(() => assertPercentagesSumTo100([33.34, 33.33, 33.33])).not.toThrow();
  });

  it("throws with the label and total when the sum is off", () => {
    expect(() => assertPercentagesSumTo100([50, 25], { label: "Department allocations" })).toThrow(
      /Department allocations must sum to 100% \(currently 75\.00%\)/,
    );
  });
});

describe("splitByDepartment", () => {
  const POOL = 8_214.285714285714;

  it("splits the pool across departments by allocation percentage", () => {
    const shares = splitByDepartment(POOL, DEPARTMENTS);

    expect(shares).toEqual([
      { name: "Sales", allocationPercent: 50, amount: expect.closeTo(4_107.14, 2) },
      { name: "Operations", allocationPercent: 25, amount: expect.closeTo(2_053.57, 2) },
      { name: "Administration", allocationPercent: 15, amount: expect.closeTo(1_232.14, 2) },
      { name: "Human Resources", allocationPercent: 5, amount: expect.closeTo(410.71, 2) },
      { name: "Finance & Accounting", allocationPercent: 5, amount: expect.closeTo(410.71, 2) },
    ]);
  });

  it("sums back to the full pool", () => {
    const shares = splitByDepartment(POOL, DEPARTMENTS);
    const total = shares.reduce((sum, share) => sum + share.amount, 0);

    expect(total).toBeCloseTo(POOL, 1);
  });
});

describe("splitByPosition", () => {
  it("splits a department's share across positions by allocation percentage", () => {
    const positions = [
      { name: "Operations Manager", allocationPercent: 60 },
      { name: "Operations Staff", allocationPercent: 40 },
    ];

    const shares = splitByPosition(2_000, positions);

    expect(shares).toEqual([
      { name: "Operations Manager", allocationPercent: 60, amount: 1_200 },
      { name: "Operations Staff", allocationPercent: 40, amount: 800 },
    ]);
  });
});

describe("splitSalesShareForRoles", () => {
  const CP_SPLITS = [
    { shareRole: "deal_owner", percent: 40 },
    { shareRole: "supporting_salesperson", percent: 30 },
    { shareRole: "sales_director", percent: 30 },
  ];

  it("splits the supporting-salesperson percentage evenly between two filled slots", () => {
    const owner = { id: "owner" };
    const support1 = { id: "support-1" };
    const support2 = { id: "support-2" };
    const director = { id: "director" };

    const shares = splitSalesShareForRoles(1_000, CP_SPLITS, {
      deal_owner: owner,
      supporting_salespeople: [support1, support2],
      sales_director: director,
    });

    expect(shares).toEqual([
      { role: "deal_owner", employee: owner, amount: 400 },
      { role: "supporting_salesperson", employee: support1, amount: 150 },
      { role: "supporting_salesperson", employee: support2, amount: 150 },
      { role: "sales_director", employee: director, amount: 300 },
    ]);
  });

  it("gives the full supporting-salesperson percentage to a single filled slot", () => {
    const owner = { id: "owner" };
    const support1 = { id: "support-1" };

    const shares = splitSalesShareForRoles(1_000, CP_SPLITS, {
      deal_owner: owner,
      supporting_salespeople: [support1, null],
      sales_director: null,
    });

    expect(shares).toEqual([
      { role: "deal_owner", employee: owner, amount: 400 },
      { role: "supporting_salesperson", employee: support1, amount: 300 },
    ]);
  });

  it("drops a role entirely when no participant fills it, without redistributing its percentage", () => {
    const owner = { id: "owner" };

    const shares = splitSalesShareForRoles(1_000, CP_SPLITS, {
      deal_owner: owner,
      supporting_salespeople: [],
      sales_director: null,
    });

    expect(shares).toEqual([{ role: "deal_owner", employee: owner, amount: 400 }]);
  });

  it("handles Strategic 4-role split (40/20/20/20) correctly with all roles filled", () => {
    const owner = { id: "owner" };
    const closer = { id: "closer" };
    const support1 = { id: "support-1" };
    const support2 = { id: "support-2" };
    const director = { id: "director" };

    const STRATEGIC_SPLITS = [
      { shareRole: "deal_owner", percent: 40 },
      { shareRole: "closing_salesperson", percent: 20 },
      { shareRole: "supporting_salesperson", percent: 20 },
      { shareRole: "sales_director", percent: 20 },
    ];

    const shares = splitSalesShareForRoles(1_000, STRATEGIC_SPLITS, {
      deal_owner: owner,
      closing_salesperson: closer,
      supporting_salespeople: [support1, support2],
      sales_director: director,
    });

    expect(shares).toEqual([
      { role: "deal_owner", employee: owner, amount: 400 },
      { role: "closing_salesperson", employee: closer, amount: 200 },
      { role: "supporting_salesperson", employee: support1, amount: 100 },
      { role: "supporting_salesperson", employee: support2, amount: 100 },
      { role: "sales_director", employee: director, amount: 200 },
    ]);
  });

  it("handles Strategic split with unfilled closing salesperson without redistributing", () => {
    const owner = { id: "owner" };
    const director = { id: "director" };

    const STRATEGIC_SPLITS = [
      { shareRole: "deal_owner", percent: 40 },
      { shareRole: "closing_salesperson", percent: 20 },
      { shareRole: "supporting_salesperson", percent: 20 },
      { shareRole: "sales_director", percent: 20 },
    ];

    const shares = splitSalesShareForRoles(1_000, STRATEGIC_SPLITS, {
      deal_owner: owner,
      closing_salesperson: null,
      supporting_salespeople: [],
      sales_director: director,
    });

    expect(shares).toEqual([
      { role: "deal_owner", employee: owner, amount: 400 },
      { role: "sales_director", employee: director, amount: 200 },
    ]);
  });
});

describe("deriveProjectType", () => {
  it("returns SSP when no support salespeople are present", () => {
    expect(deriveProjectType({ supportSales1Id: null, supportSales2Id: null })).toBe("SSP");
  });

  it("returns SSP when support IDs are empty strings", () => {
    expect(deriveProjectType({ supportSales1Id: "", supportSales2Id: "" })).toBe("SSP");
  });

  it("returns CP when support_sales_1 is filled", () => {
    expect(deriveProjectType({ supportSales1Id: "abc-123", supportSales2Id: null })).toBe("CP");
  });

  it("returns CP when support_sales_2 is filled", () => {
    expect(deriveProjectType({ supportSales1Id: null, supportSales2Id: "def-456" })).toBe("CP");
  });

  it("returns CP when both support sales are filled", () => {
    expect(deriveProjectType({ supportSales1Id: "abc", supportSales2Id: "def" })).toBe("CP");
  });

  it("preserves Strategic override even when no support sales are present", () => {
    expect(deriveProjectType({ supportSales1Id: null, supportSales2Id: null, currentProjectType: "STRATEGIC" })).toBe("STRATEGIC");
  });

  it("preserves Strategic override when support sales are present", () => {
    expect(deriveProjectType({ supportSales1Id: "abc", supportSales2Id: "def", currentProjectType: "STRATEGIC" })).toBe("STRATEGIC");
  });

  it("ignores currentProjectType when it is SSP (auto-derives normally)", () => {
    expect(deriveProjectType({ supportSales1Id: "abc", supportSales2Id: null, currentProjectType: "SSP" })).toBe("CP");
  });

  it("ignores currentProjectType when it is CP (auto-derives normally)", () => {
    expect(deriveProjectType({ supportSales1Id: null, supportSales2Id: null, currentProjectType: "CP" })).toBe("SSP");
  });
});

describe("calculateCommissionBreakdown", () => {
  it("produces Commissionable Revenue, the Pool, and the department split from a contract value", () => {
    const breakdown = calculateCommissionBreakdown({
      contractValue: 1_000_000,
      vatPercent: 12,
      withholdingPercent: 8,
      poolPercent: 1,
      departments: DEPARTMENTS,
    });

    expect(breakdown.commissionableRevenue).toBeCloseTo(821_428.57, 2);
    expect(breakdown.commissionPool).toBeCloseTo(8_214.29, 2);
    expect(breakdown.departmentShares.find((share) => share.name === "Sales").amount).toBeCloseTo(4_107.14, 2);
  });

  it("returns a zero pool for a zero-value opportunity", () => {
    const breakdown = calculateCommissionBreakdown({
      contractValue: 0,
      vatPercent: 12,
      withholdingPercent: 8,
      poolPercent: 1,
      departments: DEPARTMENTS,
    });

    expect(breakdown.commissionPool).toBe(0);
  });

  // Issue #42: threading retentionPercent through must not change a caller
  // that never passes one — this is the Commission Pool's own function.
  it("is unaffected when retentionPercent is omitted, and applies it when given", () => {
    const withoutRetention = calculateCommissionBreakdown({
      contractValue: 1_000_000,
      vatPercent: 12,
      withholdingPercent: 8,
      poolPercent: 1,
      departments: DEPARTMENTS,
    });
    const withRetention = calculateCommissionBreakdown({
      contractValue: 1_000_000,
      vatPercent: 12,
      withholdingPercent: 8,
      retentionPercent: 1,
      poolPercent: 1,
      departments: DEPARTMENTS,
    });

    expect(withoutRetention.commissionableRevenue).toBeCloseTo(821_428.57, 2);
    expect(withRetention.commissionableRevenue).toBeCloseTo(813_214.29, 2);
    expect(withRetention.commissionableRevenue).toBeLessThan(withoutRetention.commissionableRevenue);
  });
});

describe("resolveEffectiveRatesFromList", () => {
  const rateList = [
    { rate_type: "VAT", percent: 12, effective_from: "2025-01-01" },
    { rate_type: "WITHHOLDING", percent: 8, effective_from: "2025-01-01" },
    { rate_type: "POOL", percent: 1, effective_from: "2025-01-01" },
    { rate_type: "VAT", percent: 10, effective_from: "2026-06-01" },
    { rate_type: "POOL", percent: 1.5, effective_from: "2026-06-01" },
  ];

  it("resolves rates effective on a given historical date", () => {
    const rates2025 = resolveEffectiveRatesFromList(rateList, "2025-05-15");
    expect(rates2025).toEqual({ vatPercent: 12, withholdingPercent: 8, poolPercent: 1 });

    const rates2026 = resolveEffectiveRatesFromList(rateList, "2026-07-01");
    expect(rates2026).toEqual({ vatPercent: 10, withholdingPercent: 8, poolPercent: 1.5 });
  });

  it("throws when a rate type is missing for the date", () => {
    expect(() => resolveEffectiveRatesFromList(rateList, "2024-01-01")).toThrow(
      /No effective Commission Rate found for VAT/,
    );
  });

  // Issue #42: adding RETENTION to the rate-type set must not make this
  // throw for every deal in a company that has never configured one.
  it("never requires a Retention rate — the returned shape is unchanged when none exists", () => {
    expect(resolveEffectiveRatesFromList(rateList, "2025-05-15")).toEqual({
      vatPercent: 12,
      withholdingPercent: 8,
      poolPercent: 1,
    });
  });
});

describe("resolveOptionalRateFromList", () => {
  const rateList = [
    { rate_type: "VAT", percent: 12, effective_from: "2025-01-01" },
    { rate_type: "RETENTION", percent: 1, effective_from: "2026-03-01" },
  ];

  it("resolves the latest rate of the given type effective on or before the date", () => {
    expect(resolveOptionalRateFromList(rateList, "2026-07-01", "RETENTION")).toBe(1);
  });

  it("returns null, never throws, when no rate of that type has been set yet", () => {
    expect(resolveOptionalRateFromList(rateList, "2026-01-01", "RETENTION")).toBeNull();
    expect(resolveOptionalRateFromList([], "2026-07-01", "RETENTION")).toBeNull();
  });
});

describe("aggregateOpportunityCommissions", () => {
  const RATES = { vatPercent: 12, withholdingPercent: 8, poolPercent: 1 };
  const SPLITS = {
    SSP: [
      { shareRole: "deal_owner", percent: 80 },
      { shareRole: "sales_director", percent: 20 },
    ],
    CP: [
      { shareRole: "deal_owner", percent: 60 },
      { shareRole: "supporting_salesperson", percent: 30 },
      { shareRole: "sales_director", percent: 10 },
    ],
    STRATEGIC: [
      { shareRole: "deal_owner", percent: 50 },
      { shareRole: "supporting_salesperson", percent: 30 },
      { shareRole: "sales_director", percent: 20 },
    ],
  };

  const alice = { id: "emp-alice", name: "Alice", avatar_path: null };
  const bob = { id: "emp-bob", name: "Bob", avatar_path: null };
  const carol = { id: "emp-carol", name: "Carol", avatar_path: null };
  const daveDirector = { id: "emp-dave", name: "Dave Director", avatar_path: null };

  const opp1 = {
    id: "opp-1",
    opportunity_no: "SOR-001",
    project_title: "SSP Won Deal",
    client_name: "Client A",
    expected_value: 1_000_000,
    status: "AWARDED",
    project_type: "SSP",
    contract_date: "2026-03-01",
    deal_owner: alice,
    support_1: null,
    support_2: null,
    sales_director: daveDirector,
  };

  const opp2 = {
    id: "opp-2",
    opportunity_no: "SOR-002",
    project_title: "CP Won Deal",
    client_name: "Client B",
    expected_value: 2_000_000,
    status: "CLOSED_WON",
    project_type: "CP",
    contract_date: "2026-03-15",
    deal_owner: bob,
    support_1: alice,
    support_2: carol,
    sales_director: daveDirector,
  };

  const oppPipeline = {
    id: "opp-3",
    opportunity_no: "SOR-003",
    project_title: "Early Lead",
    client_name: "Client C",
    expected_value: 500_000,
    status: "LEAD",
    project_type: "SSP",
    contract_date: null,
    created_at: "2026-03-20",
    deal_owner: alice,
  };

  const oppLost = {
    id: "opp-4",
    opportunity_no: "SOR-004",
    project_title: "Lost Deal",
    client_name: "Client D",
    expected_value: 800_000,
    status: "CLOSED_LOST",
    project_type: "SSP",
    contract_date: null,
    deal_owner: alice,
  };

  it("leaves out a deal dated before the first Commission Rate instead of throwing (M2)", () => {
    const rateList = [
      { rate_type: "VAT", percent: 12, effective_from: "2026-01-01" },
      { rate_type: "WITHHOLDING", percent: 8, effective_from: "2026-01-01" },
      { rate_type: "POOL", percent: 1, effective_from: "2026-01-01" },
    ]
    const oldDeal = { ...opp1, id: "opp-old", contract_date: "2025-06-30" }
    const agg = aggregateOpportunityCommissions({
      opportunities: [opp1, oldDeal],
      ratesResolver: (asOf) => resolveEffectiveRatesFromList(rateList, asOf),
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      scope: "REALIZED",
    })
    expect(agg.totalDealsCount).toBe(1)
    expect(agg.wonDealsCount).toBe(1)
    expect(agg.totalContractValue).toBe(1_000_000)
    expect(agg.dealLedger.map((d) => d.id)).toEqual(["opp-1"])
    expect(agg.unratedDeals).toEqual([expect.objectContaining({ id: "opp-old", contractDate: "2025-06-30" })])
  })

  it("filters an undated deal by the Manila day it was made, not the UTC day (M4)", () => {
    // 7:30 AM Manila on March 1 is still February 28 in UTC.
    const early = { ...oppPipeline, id: "opp-early", created_at: "2026-02-28T23:30:00.000Z" }
    const agg = aggregateOpportunityCommissions({
      opportunities: [early],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      scope: "FORECAST",
      dateFilter: { startDate: "2026-03-01", endDate: "2026-03-31" },
    })
    expect(agg.dealLedger.map((d) => d.id)).toEqual(["opp-early"])
  })

  it("aggregates realized deals by default (excluding pipeline leads and closed lost)", () => {
    const agg = aggregateOpportunityCommissions({
      opportunities: [opp1, opp2, oppPipeline, oppLost],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      scope: "REALIZED",
    });

    expect(agg.totalDealsCount).toBe(2);
    expect(agg.wonDealsCount).toBe(2);
    expect(agg.totalContractValue).toBe(3_000_000);

    // Opp1: 1M -> CommRev = 821,428.57, Pool = 8,214.29
    // Opp2: 2M -> CommRev = 1,642,857.14, Pool = 16,428.57
    // Total CommRev = 2,464,285.71, Total Pool = 24,642.86
    expect(agg.totalCommissionableRevenue).toBeCloseTo(2_464_285.71, 2);
    expect(agg.totalCommissionPool).toBeCloseTo(24_642.86, 2);

    // Sales Department total (50% of pool): 12,321.43
    expect(agg.salesDeptTotal).toBeCloseTo(12_321.43, 2);
    expect(agg.otherDeptsTotal).toBeCloseTo(12_321.43, 2);

    // Regulation CCPR-2026-001 splits, applied identically regardless of
    // project type — SSP is 80% deal owner / 20% sales director, no
    // supporting-salesperson row (see supabase/migrations/0032).
    // Alice earned:
    // - From opp1 (SSP Deal Owner, 80% of Sales share 4,107.14): 3,285.71
    // - From opp2 (CP Support Rep, 30% split / 2 supporters = 15% of Sales share 8,214.29): 1,232.14
    // Total Alice = 4,517.86
    const aliceMetrics = agg.salesEmployees.find((e) => e.employeeId === "emp-alice");
    expect(aliceMetrics).toBeDefined();
    expect(aliceMetrics.totalCommissionShare).toBeCloseTo(4_517.86, 2);
    expect(aliceMetrics.wonDealsCount).toBe(2);
    expect(aliceMetrics.totalContractValue).toBe(3_000_000);
    expect(aliceMetrics.roleBreakdown.deal_owner).toBeCloseTo(3_285.71, 2);
    expect(aliceMetrics.roleBreakdown.supporting_salesperson).toBeCloseTo(1_232.14, 2);

    // Bob (Opp2 Deal Owner: 60% of Sales share 8,214.29): 4,928.57
    const bobMetrics = agg.salesEmployees.find((e) => e.employeeId === "emp-bob");
    expect(bobMetrics.totalCommissionShare).toBeCloseTo(4_928.57, 2);

    // Dave Director earns his 20% Sales Director share on both deals:
    // - Opp1 (SSP Sales Director, 20% of Sales share 4,107.14): 821.43
    // - Opp2 (CP Sales Director, 10% of Sales share 8,214.29): 821.43
    // Total Dave = 1,642.86
    const daveMetrics = agg.salesEmployees.find((e) => e.employeeId === "emp-dave");
    expect(daveMetrics.totalCommissionShare).toBeCloseTo(1_642.86, 2);

    // Zero discrepancy check: Sum of all rep shares = sales department total
    const sumRepShares = agg.salesEmployees.reduce((sum, e) => sum + e.totalCommissionShare, 0);
    expect(sumRepShares).toBeCloseTo(agg.salesDeptTotal, 2);
  });

  // ADR 0006 — the two cases that tell the fact-based rule apart from the
  // positional one it replaced. Both deals below sit on Stages whose
  // sort_order gives the opposite answer to the one the Contract Date gives.
  it("books a deal that has moved backwards but keeps its contract date", () => {
    const reopened = { ...opp1, id: "opp-reopened", status: "NEGOTIATION" };

    const agg = aggregateOpportunityCommissions({
      opportunities: [reopened],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      scope: "REALIZED",
    });

    // Negotiation sorts before the anchor, so the positional rule dropped this
    // deal out of the pool the moment it was re-opened. It was awarded; the
    // award has not been undone.
    expect(agg.totalDealsCount).toBe(1);
    expect(agg.wonDealsCount).toBe(1);
    expect(agg.totalContractValue).toBe(1_000_000);
  });

  it("does not book a deal sitting past the anchor with no contract date", () => {
    const unstamped = { ...opp1, id: "opp-unstamped", contract_date: null };

    const agg = aggregateOpportunityCommissions({
      opportunities: [unstamped],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      scope: "REALIZED",
    });

    // The positional rule booked this on position alone. Nothing recorded that
    // the deal was ever won, so nothing books it.
    expect(agg.totalDealsCount).toBe(0);
    expect(agg.totalContractValue).toBe(0);
    expect(agg.totalCommissionPool).toBe(0);
  });

  it("counts only open deals before Awarded when scope is FORECAST", () => {
    const agg = aggregateOpportunityCommissions({
      opportunities: [opp1, opp2, oppPipeline, oppLost],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      scope: "FORECAST",
    });

    expect(agg.totalDealsCount).toBe(1); // only oppPipeline
    expect(agg.wonDealsCount).toBe(0);
    expect(agg.totalContractValue).toBe(500_000);
  });

  it("leaves an AWARDED deal with no Contract Date out of Projected (#1105)", () => {
    const unstamped = { ...opp1, id: "opp-unstamped", contract_date: null };
    const args = {
      opportunities: [unstamped, oppPipeline],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
    };
    const projected = aggregateOpportunityCommissions({ ...args, scope: "FORECAST" });
    const realized = aggregateOpportunityCommissions({ ...args, scope: "REALIZED" });

    expect(projected.totalContractValue).toBe(500_000);
    expect(realized.totalContractValue).toBe(0);
  });

  it("counts an AWARDED deal with a Contract Date in Realized only", () => {
    const args = {
      opportunities: [opp1, oppPipeline],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
    };
    const realized = aggregateOpportunityCommissions({ ...args, scope: "REALIZED" });
    const projected = aggregateOpportunityCommissions({ ...args, scope: "FORECAST" });

    expect(realized.totalContractValue).toBe(1_000_000);
    expect(projected.totalContractValue).toBe(500_000);
  });

  it("filters by date range correctly", () => {
    const agg = aggregateOpportunityCommissions({
      opportunities: [opp1, opp2],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: SPLITS,
      dateFilter: { startDate: "2026-03-10", endDate: "2026-03-31" },
    });

    expect(agg.totalDealsCount).toBe(1);
    expect(agg.dealLedger[0].id).toBe("opp-2");
  });

  it("aggregates Strategic deals with 4-role split (40/20/20/20) and tracks unattributed amounts", () => {
    const STRATEGIC_SPLITS = {
      ...SPLITS,
      STRATEGIC: [
        { shareRole: "deal_owner", percent: 40 },
        { shareRole: "closing_salesperson", percent: 20 },
        { shareRole: "supporting_salesperson", percent: 20 },
        { shareRole: "sales_director", percent: 20 },
      ],
    };

    const oppStrategic = {
      id: "opp-strat",
      opportunity_no: "SOR-STRAT",
      project_title: "Strategic Won Deal",
      client_name: "Strategic Client",
      expected_value: 1_000_000,
      status: "AWARDED",
      project_type: "STRATEGIC",
      contract_date: "2026-04-01",
      deal_owner: alice,
      closing_sales: bob,
      support_1: carol,
      support_2: null,
      sales_director: daveDirector,
    };

    const oppStratMissingCloser = {
      id: "opp-strat-unfilled",
      opportunity_no: "SOR-STRAT-UNFILLED",
      project_title: "Strategic Deal Unfilled Closer",
      client_name: "Client Unfilled",
      expected_value: 1_000_000,
      status: "AWARDED",
      project_type: "STRATEGIC",
      contract_date: "2026-04-02",
      deal_owner: alice,
      closing_sales: null, // missing closing salesperson
      support_1: null,
      support_2: null,
      sales_director: daveDirector,
    };

    const agg = aggregateOpportunityCommissions({
      opportunities: [oppStrategic, oppStratMissingCloser],
      ratesResolver: () => RATES,
      departments: DEPARTMENTS,
      splitsByProjectType: STRATEGIC_SPLITS,
      scope: "REALIZED",
    });

    expect(agg.totalDealsCount).toBe(2);
    // Sales share per 1M deal = 4,107.14
    // Opp 1 (fully filled):
    // Alice (deal_owner 40%): 1,642.86
    // Bob (closing_salesperson 20%): 821.43
    // Carol (supporting_salesperson 20%): 821.43
    // Dave (sales_director 20%): 821.43
    // Opp 2 (missing closer & support):
    // Alice (deal_owner 40%): 1,642.86
    // Dave (sales_director 20%): 821.43
    // Unattributed (closer 20% + support 20% = 40% of 4,107.14): 1,642.86
    const ledgerStrat = agg.dealLedger.find((d) => d.id === "opp-strat");
    expect(ledgerStrat.hasMissingParticipants).toBe(false);
    expect(ledgerStrat.unattributedSalesAmount).toBeCloseTo(0, 2);

    const ledgerUnfilled = agg.dealLedger.find((d) => d.id === "opp-strat-unfilled");
    expect(ledgerUnfilled.hasMissingParticipants).toBe(true);
    expect(ledgerUnfilled.unattributedSalesAmount).toBeCloseTo(1_642.86, 2);

    const bobMetrics = agg.salesEmployees.find((e) => e.employeeId === "emp-bob");
    expect(bobMetrics.roleBreakdown.closing_salesperson).toBeCloseTo(821.43, 2);
  });
});

describe("assertPercentagesInRange", () => {
  it("accepts 0 and 100 and values between", () => {
    expect(() => assertPercentagesInRange([0, 50, 100])).not.toThrow();
  });

  it("refuses a negative value even when the total is 100", () => {
    expect(() => assertPercentagesInRange([-5, 105], { label: "Department allocations" })).toThrow(
      /Department allocations must each be between 0% and 100%/,
    );
  });

  it("refuses a value above 100 and a non-number", () => {
    expect(() => assertPercentagesInRange([100.5])).toThrow();
    expect(() => assertPercentagesInRange([Number.NaN])).toThrow();
  });
});
