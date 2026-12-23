import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { renderWithProviders, setupUser } from "../../test/support";
import OpportunitiesPage from "../../pages/sors/index";
import { opportunityService } from "../../services/opportunityService";
import { makeFlowSnapshot } from "../../test/factories";
import { salesFlowService } from "../../services/salesFlowService";

const MOCK_OPP_1 = {
  id: "opp-uuid-1",
  opportunity_no: "SOR-2026-0001",
  serial_no: 1,
  sales_reference: "S01234",
  client_name: "Acme Corp",
  project_title: "Acme CCTV Rollout",
  expected_value: 500000,
  status: "LEAD",
  project_type: "SSP",
  lead_source: "LGU",
  registration_date: "2026-08-01",
  deal_owner_id: "user-1",
  deal_owner: { id: "user-1", name: "Alice", avatar_path: null, department: "SALES" },
  registered_by: "user-1",
};

const MOCK_OPP_2 = {
  id: "opp-uuid-2",
  opportunity_no: "SOR-2026-0002",
  serial_no: 2,
  sales_reference: "S01235",
  client_name: "Beta Industries",
  project_title: "Beta Network Upgrade",
  expected_value: 250000,
  status: "QUALIFIED",
  project_type: "CP",
  lead_source: "DIRECT",
  registration_date: "2026-08-02",
  deal_owner_id: "user-2",
  deal_owner: { id: "user-2", name: "Bob", avatar_path: null, department: "SALES" },
  registered_by: "user-2",
};

vi.mock("../../services/opportunityService", () => ({
  opportunityService: {
    getOpportunities: vi.fn(async () => [MOCK_OPP_1, MOCK_OPP_2]),
    getOpportunityById: vi.fn(async (id) => {
      if (id === "opp-uuid-1") return MOCK_OPP_1;
      if (id === "opp-uuid-2") return MOCK_OPP_2;
      return null;
    }),
    getItems: vi.fn(async () => []),
    getNotes: vi.fn(async () => []),
    getMembers: vi.fn(async () => []),
    getStageChecklist: vi.fn(async () => []),
    getBlockedDeals: vi.fn(async () => ({})),
    getDeadlineStatuses: vi.fn(async () => ({})),
    checkDeadlineNotifications: vi.fn(async () => []),
  },
}));

vi.mock("../../services/employeeService", () => ({
  employeeService: {
    getAllEmployees: vi.fn(async () => [
      { id: "user-1", name: "Alice", department: "SALES", subDepartment: "" },
      { id: "user-2", name: "Bob", department: "SALES", subDepartment: "" },
    ]),
  },
}));

vi.mock("../../services/leadSourceService", () => ({
  leadSourceService: {
    getActiveLeadSources: vi.fn(async () => [
      { value: "LGU", label: "LGU" },
      { value: "DIRECT", label: "Direct" },
    ]), getAllLeadSources: vi.fn(async () => [
      { value: "LGU", label: "LGU" },
      { value: "DIRECT", label: "Direct" },
    ]),
  },
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", name: "Alice", accessRights: { super_admin: "full" } },
  }),
}));

// The register opens on My work the first time; these tests are about the
// List, so they start from a person who last used it.
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("opportunitiesView", "list");
});

describe("OpportunitiesPage Deep Linking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("applies employee filter when navigated to with ?employee=", async () => {
    renderWithProviders(
      <MemoryRouter
        initialEntries={[
          "/opportunities?employee=user-2",
        ]}
      >
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Beta Network Upgrade")).toBeInTheDocument();
    });
  });
});

describe("Sales Director visibility — blocked deals (ticket 6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    opportunityService.getOpportunities.mockResolvedValue([MOCK_OPP_1, MOCK_OPP_2]);
  });

  it("flags a blocked deal in the register with what it's missing", async () => {
    opportunityService.getBlockedDeals.mockResolvedValue({
      "opp-uuid-1": [{ id: "req-1", label: "Bid documents checked" }],
    });

    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    await screen.findByText("Acme CCTV Rollout");
    expect(await screen.findByTitle(/Blocked on: Bid documents checked/i)).toBeInTheDocument();
  });

  it("lets a Sales Director filter the register down to only blocked deals", async () => {
    opportunityService.getBlockedDeals.mockResolvedValue({
      "opp-uuid-1": [{ id: "req-1", label: "Bid documents checked" }],
    });
    const user = setupUser();

    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    await screen.findByText("Beta Network Upgrade");
    // Issue #206 — every filter lives inside the Filters popover now.
    await user.click(screen.getByText("Filters"));
    await user.click(screen.getByRole("button", { name: /^blocked$/i }));

    expect(screen.getByText("Acme CCTV Rollout")).toBeInTheDocument();
    expect(screen.queryByText("Beta Network Upgrade")).toBeNull();
  });

  it("shows no blocked marker for a register with nothing outstanding", async () => {
    opportunityService.getBlockedDeals.mockResolvedValue({});

    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    await screen.findByText("Acme CCTV Rollout");
    expect(screen.queryByTitle(/Blocked on:/i)).toBeNull();
  });
});

describe("Deadline kind — countdown + notifications (ticket 7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    opportunityService.getOpportunities.mockResolvedValue([MOCK_OPP_1, MOCK_OPP_2]);
  });

  it("marks a deal past its deadline in the register", async () => {
    opportunityService.getDeadlineStatuses.mockResolvedValue({
      "opp-uuid-1": {
        condition: { label: "Confirm receipt" },
        daysRemaining: -2,
        isBreached: true,
        isApproaching: false,
      },
    });

    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    await screen.findByText("Acme CCTV Rollout");
    expect(await screen.findByTitle('Deadline passed: “Confirm receipt”')).toBeInTheDocument();
  });

  it("checks for approach/breach notifications once, against the open deals loaded", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    await screen.findByText("Acme CCTV Rollout");

    await waitFor(() => expect(opportunityService.checkDeadlineNotifications).toHaveBeenCalledTimes(1));
    const [checked] = opportunityService.checkDeadlineNotifications.mock.calls[0];
    expect(checked.map((o) => o.id).sort()).toEqual(["opp-uuid-1", "opp-uuid-2"]);
  });
});

// Issue #199 — Open pipeline value follows the glossary: no Contract Date and
// not on a Terminal Stage, each flow SOR judged against its own snapshot.
describe("Open Pipeline value", () => {
  const snapshotData = {
    wonStageId: "stage-won",
    stages: [
      { id: "stage-lead", name: "Lead", is_terminal: false },
      { id: "stage-won", name: "Won", is_terminal: false },
      { id: "stage-delivery", name: "Delivery", is_terminal: false },
      { id: "stage-lost", name: "Lost", is_terminal: true },
    ],
  }
  const row = (id, title, value, extra) => ({
    ...MOCK_OPP_1,
    id,
    serial_no: value,
    project_title: title,
    expected_value: value,
    contract_date: null,
    ...extra,
  })
  let openFlow, wonFlow, lostFlow, openLegacy, wonLegacy

  beforeEach(() => {
    vi.clearAllMocks()
    const snapshot = makeFlowSnapshot({ snapshot_data: snapshotData })
    const flow = { sale_type_id: "st-1", flow_snapshot_id: snapshot.id, status: "LEAD" }
    openFlow = row("o-open-flow", "Open flow deal", 1000, { ...flow, flow_stage_id: "stage-lead" })
    wonFlow = row("o-won-flow", "Won flow deal", 20000, { ...flow, flow_stage_id: "stage-delivery", contract_date: "2026-08-10" })
    lostFlow = row("o-lost-flow", "Lost flow deal", 300000, { ...flow, flow_stage_id: "stage-lost" })
    openLegacy = row("o-open-legacy", "Open legacy deal", 4000, { status: "NEGOTIATION" })
    wonLegacy = row("o-won-legacy", "Won legacy deal", 50000, { status: "AWARDED", contract_date: "2026-08-11" })
    opportunityService.getOpportunities.mockResolvedValue([openFlow, wonFlow, lostFlow, openLegacy, wonLegacy])
  })

  const renderPage = (search = "") =>
    renderWithProviders(
      <MemoryRouter initialEntries={[`/opportunities${search}`]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    )

  it("adds up only SORs with no Contract Date on a non-terminal Stage", async () => {
    renderPage()

    expect(await screen.findByText("₱5,000.00")).toBeInTheDocument()
  })

  it("lists exactly those SORs under the Open filter", async () => {
    renderPage("?status=OPEN")

    expect(await screen.findByText("Open flow deal")).toBeInTheDocument()
    expect(await screen.findByText("Open legacy deal")).toBeInTheDocument()
    expect(screen.queryByText("Won flow deal")).toBeNull()
    expect(screen.queryByText("Lost flow deal")).toBeNull()
    expect(screen.queryByText("Won legacy deal")).toBeNull()
    expect(screen.getByText("₱5,000.00")).toBeInTheDocument()
  })

  it("still flags a won SOR working through a post-award Stage as Blocked, and leaves the lost one out", async () => {
    opportunityService.getBlockedDeals.mockResolvedValue({
      "o-won-flow": [{ id: "req-1", label: "Delivery receipt" }],
    })

    renderPage()

    expect(await screen.findByTitle(/Blocked on: Delivery receipt/i)).toBeInTheDocument()
    await waitFor(() => {
      const scoped = opportunityService.getBlockedDeals.mock.calls.at(-1)[0].map((o) => o.id)
      expect(scoped).toEqual(expect.arrayContaining(["o-won-flow", "o-open-flow", "o-won-legacy"]))
      expect(scoped).not.toContain("o-lost-flow")
    })
  })

  // Issue #206 — Won sits beside Open pipeline in the toolbar.
  it("shows the Won total for Realized SORs alongside Open pipeline", async () => {
    renderPage()

    expect(await screen.findByText("₱5,000.00")).toBeInTheDocument()
    expect(screen.getByText("₱70,000.00")).toBeInTheDocument()
  })
})

// Issue #206 — the register's default order sinks a Terminal Stage SOR to
// the bottom; an explicit column sort overrides it.
describe("default sort sinks Terminal Stage SORs", () => {
  const row = (id, serialNo, extra) => ({
    ...MOCK_OPP_1,
    id,
    serial_no: serialNo,
    client_name: `Company ${serialNo}`,
    project_title: `Project ${serialNo}`,
    ...extra,
  })
  let notTerminal, terminal

  beforeEach(() => {
    vi.clearAllMocks()
    // Terminal (CLOSED_WON) has the higher serial_no — under the untouched
    // "SOR" sort it would render first, but it must sink below the
    // still-moving one instead.
    notTerminal = row("o-open", 1, { status: "NEGOTIATION" })
    terminal = row("o-terminal", 2, { status: "CLOSED_WON" })
    opportunityService.getOpportunities.mockResolvedValue([notTerminal, terminal])
  })

  const renderPage = () =>
    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    )

  const rowOrder = () =>
    screen
      .getAllByText(/^Company \d$/)
      .map((el) => el.textContent)

  it("sinks the Terminal Stage SOR below the still-moving one by default", async () => {
    renderPage()

    await screen.findByText("Company 1")
    expect(rowOrder()).toEqual(["Company 1", "Company 2"])
  })

  it("lets an explicit column sort override the sink", async () => {
    const user = setupUser()
    renderPage()

    await screen.findByText("Company 1")
    // Sorting by No. is an explicit choice even though it happens to be the
    // same field the default order reads — clicking the header is what
    // flips hasExplicitSort. Ascending first (ties the sink's own order),
    // then descending — which the sink would never produce, since it always
    // sinks the terminal SOR regardless of column direction.
    // The page title also reads "SOR Register", so target the column header.
    await user.click(within(screen.getByRole("columnheader", { name: /^SOR/ })).getByRole("button"))
    await user.click(within(screen.getByRole("columnheader", { name: /^SOR/ })).getByRole("button"))

    expect(rowOrder()).toEqual(["Company 2", "Company 1"])
  })
})

describe("SOR register paging", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    ...MOCK_OPP_1,
    id: `opp-many-${i + 1}`,
    serial_no: i + 1,
    sales_reference: `S${String(i + 1).padStart(5, "0")}`,
    project_title: `Paged project ${i + 1}`,
  }));

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    opportunityService.getOpportunities.mockResolvedValue(many);
  });

  it("shows one page of rows and pages through the rest", async () => {
    const user = setupUser();
    renderWithProviders(
      <MemoryRouter initialEntries={["/sors"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    );

    // Default sort is newest serial first: 60 down to 36 on page 1.
    expect(await screen.findByText("Paged project 60")).toBeInTheDocument();
    expect(screen.queryByText("Paged project 35")).not.toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /next page/i }));

    expect(await screen.findByText("Paged project 35")).toBeInTheDocument();
    expect(screen.queryByText("Paged project 60")).not.toBeInTheDocument();
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
  });
});

// Issue #814 — Lost deals are out of the default list; the Lost filter shows
// them with the reason they were lost for.
describe("Lost deals in the register (#814)", () => {
  const snapshot = makeFlowSnapshot({
    snapshot_data: {
      wonStageId: "stage-won",
      stages: [
        { id: "stage-lead", name: "Lead", is_terminal: false },
        { id: "stage-lost", name: "Lost", is_terminal: true, terminal_outcome: "lost" },
      ],
    },
  })
  const flow = {
    sale_type_id: "st-1",
    flow_snapshot_id: snapshot.id,
    flow_snapshot: { snapshot_data: snapshot.snapshot_data },
    status: "LEAD",
  }
  const open = { ...MOCK_OPP_1, ...flow, id: "o-open", project_title: "Still open deal", flow_stage_id: "stage-lead" }
  const lostCoded = {
    ...MOCK_OPP_2, ...flow, id: "o-lost-1", serial_no: 3, project_title: "Coded lost deal",
    flow_stage_id: "stage-lost", lost_reason_code: "NO_RESPONSE", lost_reason: null,
  }
  const lostOld = {
    ...MOCK_OPP_2, ...flow, id: "o-lost-2", serial_no: 4, project_title: "Old lost deal",
    flow_stage_id: "stage-lost", lost_reason_code: null, lost_reason: "Client went silent",
  }

  beforeEach(() => {
    vi.clearAllMocks()
    opportunityService.getOpportunities.mockResolvedValue([open, lostCoded, lostOld])
  })

  const renderPage = (search = "") =>
    renderWithProviders(
      <MemoryRouter initialEntries={[`/opportunities${search}`]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    )

  it("hides Lost deals from the default list", async () => {
    renderPage()

    expect(await screen.findByText("Still open deal")).toBeInTheDocument()
    expect(screen.queryByText("Coded lost deal")).toBeNull()
    expect(screen.queryByText("Old lost deal")).toBeNull()
  })

  it("keeps a Lost flow deal out of a Stage filter on its never-changing status", async () => {
    renderPage("?status=LEAD")

    expect(await screen.findByText("Still open deal")).toBeInTheDocument()
    expect(screen.queryByText("Coded lost deal")).toBeNull()
    expect(screen.queryByText("Old lost deal")).toBeNull()
  })

  it("the Lost filter shows them with a reason column, old free text as Other", async () => {
    const user = setupUser()
    renderPage()

    await screen.findByText("Still open deal")
    await user.click(screen.getByText("Filters"))
    await user.click(screen.getByText("All Stages"))
    await user.click(await screen.findByRole("button", { name: /^lost$/i }))

    expect(await screen.findByText("Coded lost deal")).toBeInTheDocument()
    expect(screen.getByText("Old lost deal")).toBeInTheDocument()
    expect(screen.queryByText("Still open deal")).toBeNull()
    expect(screen.getByRole("columnheader", { name: "Reason" })).toBeInTheDocument()
    expect(screen.getByText("No response from client")).toBeInTheDocument()
    expect(screen.getByText("Other: Client went silent")).toBeInTheDocument()
  })
})

// A flow SOR's `status` never moves off "LEAD", so the List's Stage filter has
// to follow the Stage the row shows. Four Project SORs sat on "Qualified" and
// were missing from the Qualified filter.
describe("Stage filter follows the Stage a flow SOR sits on", () => {
  const index = {
    flowsById: { "flow-1": { id: "flow-1", sale_type_id: "st-1" } },
    stagesById: {
      "stage-lead": { id: "stage-lead", flow_id: "flow-1", name: "Lead", sort_order: 10 },
      "stage-q": { id: "stage-q", flow_id: "flow-1", name: "Qualified", sort_order: 30 },
    },
    stagesByFlow: {
      "flow-1": [
        { id: "stage-lead", flow_id: "flow-1", name: "Lead", sort_order: 10 },
        { id: "stage-q", flow_id: "flow-1", name: "Qualified", sort_order: 30 },
      ],
    },
  }
  const flowRow = (id, title, stageId) => ({
    ...MOCK_OPP_1, id, serial_no: 10, project_title: title,
    status: "LEAD", sale_type_id: "st-1", flow_stage_id: stageId, flow_snapshot_id: null,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(salesFlowService, "getAllStagesIndex").mockResolvedValue(index)
    opportunityService.getOpportunities.mockResolvedValue([
      flowRow("f-q", "Flow deal on Qualified", "stage-q"),
      flowRow("f-lead", "Flow deal on Lead", "stage-lead"),
      { ...MOCK_OPP_2, serial_no: 11 },
    ])
  })

  it("lists a flow SOR on Qualified, and not one on Lead, when filtered to Qualified", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities?status=QUALIFIED"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText("Flow deal on Qualified")).toBeInTheDocument()
    expect(screen.queryByText("Flow deal on Lead")).toBeNull()
  })
})

describe("Status sort on flow SORs (SA9)", () => {
  const stages = [
    { id: "stage-lead", flow_id: "flow-1", name: "Lead", sort_order: 10 },
    { id: "stage-q", flow_id: "flow-1", name: "Qualified", sort_order: 30 },
  ]
  const index = {
    flowsById: { "flow-1": { id: "flow-1", sale_type_id: "st-1" } },
    stagesById: Object.fromEntries(stages.map((s) => [s.id, s])),
    stagesByFlow: { "flow-1": stages },
  }
  // Every flow SOR keeps status "LEAD"; the Stage it shows is its flow Stage.
  const flowRow = (id, title, stageId, serial) => ({
    ...MOCK_OPP_1, id, serial_no: serial, project_title: title,
    status: "LEAD", sale_type_id: "st-1", flow_stage_id: stageId, flow_snapshot_id: null,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(salesFlowService, "getAllStagesIndex").mockResolvedValue(index)
    opportunityService.getOpportunities.mockResolvedValue([
      flowRow("f-q", "Deal on Qualified", "stage-q", 12),
      flowRow("f-lead", "Deal on Lead", "stage-lead", 11),
    ])
  })

  it("orders flow SORs by the Stage they show", async () => {
    const user = setupUser()
    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    )
    await screen.findByText("Deal on Qualified")
    const order = () => screen.getAllByText(/^Deal on /).map((el) => el.textContent)
    const header = () => within(screen.getByRole("columnheader", { name: /^Status/ })).getByRole("button")

    await user.click(header())
    const first = order()
    await user.click(header())
    const second = order()
    expect([first, second]).toContainEqual(["Deal on Lead", "Deal on Qualified"])
    expect([first, second]).toContainEqual(["Deal on Qualified", "Deal on Lead"])
  })
})

// Status sits right after the SOR and SO numbers, in the headings and in
// each row's cells alike: both are drawn from one ordered column list.
describe("SOR register column order", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    opportunityService.getOpportunities.mockResolvedValue([MOCK_OPP_1])
  })

  it("shows Status third, after the SOR and SO numbers", async () => {
    renderWithProviders(
      <MemoryRouter initialEntries={["/opportunities"]}>
        <OpportunitiesPage />
      </MemoryRouter>,
    )

    await screen.findByText("Acme Corp")
    const headings = screen.getAllByRole("columnheader").map((heading) => heading.textContent)
    expect(headings.slice(0, 3)).toEqual(["SOR", "Sales Ref.", "Status"])

    const row = screen.getByText("Acme Corp").closest("tr")
    const cells = within(row).getAllByRole("cell")
    expect(cells[1]).toHaveTextContent("S01234")
    expect(cells[2]).toHaveTextContent(/lead/i)
  })
})
