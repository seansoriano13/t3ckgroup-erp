import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

import FlowStageControl from "./FlowStageControl"
import { salesFlowService } from "../../services/salesFlowService"

vi.mock("../../services/salesFlowService", () => ({
  salesFlowService: { getFlow: vi.fn() },
}))
vi.mock("./RevertStageButton", () => ({ default: () => null }))
vi.mock("./MarkLostButton", () => ({ default: () => null }))
vi.mock("./ReopenButton", () => ({ default: () => null }))

const wrap = (ui) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>)

describe("FlowStageControl gates on return stages (#831)", () => {
  const stages = [
    { id: "s1", name: "Lead", sort_order: 1 },
    { id: "s2", name: "Qualified", sort_order: 2 },
  ]
  const edges = [
    { id: "e1", from_stage_id: "s1", to_stage_id: "s2" },
    { id: "e2", from_stage_id: "s2", to_stage_id: "s1" },
  ]

  beforeEach(() => {
    vi.clearAllMocks()
    salesFlowService.getFlow.mockResolvedValue({ flow: { won_stage_id: "won" }, stages, edges })
  })

  it("keeps a forward destination blocked even if it was visited before (#831)", async () => {
    const onMove = vi.fn()
    wrap(
      <FlowStageControl
        opportunity={{ id: "opp-1", sale_type_id: "st-1", flow_stage_id: "s1" }}
        onMove={onMove}
        blockedBy={["Costing settled"]}
        returnStageIds={["s2"]}
      />,
    )

    const qualifiedTile = (await screen.findByText("Qualified")).closest("li")
    expect(qualifiedTile).toHaveAttribute("title", "Blocked — missing: Costing settled")
    expect(qualifiedTile.className).not.toContain("opacity-40"); // #1047: unreached stages share one style

    await userEvent.click(qualifiedTile)
    expect(onMove).not.toHaveBeenCalled()
  })

  it("skips gates on a backward return move (#390)", async () => {
    const onMove = vi.fn()
    wrap(
      <FlowStageControl
        opportunity={{ id: "opp-1", sale_type_id: "st-1", flow_stage_id: "s2" }}
        onMove={onMove}
        blockedBy={["Costing settled"]}
        returnStageIds={["s1"]}
      />,
    )

    const leadTile = (await screen.findByText("Lead")).closest("li")
    expect(leadTile).not.toHaveAttribute("title", "Blocked — missing: Costing settled")
    expect(leadTile.className).not.toContain("opacity-40")

    await userEvent.click(leadTile)
    expect(onMove).toHaveBeenCalledWith("s1")
  })
})

describe("FlowStageControl colors (#1600)", () => {
  const stages = [
    { id: "s1", name: "Lead", sort_order: 1, color: "sky" },
    { id: "s2", name: "Costing", sort_order: 2, color: "plum" },
    { id: "s3", name: "Won", sort_order: 3, color: "teal" },
  ]
  const edges = [
    { id: "e1", from_stage_id: "s1", to_stage_id: "s2" },
    { id: "e2", from_stage_id: "s2", to_stage_id: "s3" },
  ]

  beforeEach(() => {
    vi.clearAllMocks()
    salesFlowService.getFlow.mockResolvedValue({ flow: { won_stage_id: null }, stages, edges })
    salesFlowService.getSnapshot = vi.fn().mockResolvedValue({ snapshot_data: { stages, edges, wonStageId: null } })
  })

  const tile = async (name) => (await screen.findByText(name)).closest("li")
  const dot = (li) => li.querySelector("[aria-hidden=true]").className

  it("fills only the current Stage; past and upcoming are neutral with a dot in their own color", async () => {
    wrap(<FlowStageControl opportunity={{ id: "o", sale_type_id: "t", flow_stage_id: "s2", flow_snapshot_id: "snap" }} onMove={vi.fn()} />)
    expect((await tile("Lead")).className).toContain("bg-mauve-5")
    expect(dot(await tile("Lead"))).toContain("bg-sky-9")
    expect((await tile("Costing")).className).toContain("bg-plum-9")
    expect(await tile("Costing")).toHaveAttribute("aria-current", "step")
    expect((await tile("Won")).className).toContain("bg-mauve-3")
    expect(dot(await tile("Won"))).toContain("bg-teal-9")
  })

  it("takes colors from the saved flow version, not the live flow", async () => {
    salesFlowService.getSnapshot.mockResolvedValue({
      snapshot_data: { stages: stages.map((s) => (s.id === "s3" ? { ...s, color: "jade" } : s)), edges, wonStageId: null },
    })
    wrap(<FlowStageControl opportunity={{ id: "o", sale_type_id: "t", flow_stage_id: "s1", flow_snapshot_id: "snap" }} onMove={vi.fn()} />)
    await vi.waitFor(async () => expect(dot(await tile("Won"))).toContain("bg-jade-9"))
  })
})

describe("FlowStageControl follows the deal's flow version (SA4)", () => {
  // The deal runs version 1: Lead -> Qualified. The live flow was changed
  // since: Qualified now comes only after a new Site Visit Stage.
  const snapStages = [
    { id: "s1", name: "Lead", sort_order: 1 },
    { id: "s2", name: "Qualified", sort_order: 2 },
  ]
  const snapEdges = [{ id: "e1", from_stage_id: "s1", to_stage_id: "s2" }]
  const liveStages = [...snapStages, { id: "s4", name: "Site Visit", sort_order: 3 }]
  const liveEdges = [
    { id: "e3", from_stage_id: "s1", to_stage_id: "s4" },
    { id: "e4", from_stage_id: "s4", to_stage_id: "s2" },
  ]

  beforeEach(() => {
    vi.clearAllMocks()
    salesFlowService.getFlow.mockResolvedValue({ flow: { won_stage_id: null }, stages: liveStages, edges: liveEdges })
    salesFlowService.getSnapshot = vi.fn().mockResolvedValue({ snapshot_data: { stages: snapStages, edges: snapEdges, wonStageId: null } })
  })

  it("offers the moves of the deal's own version and leaves out Stages it does not have", async () => {
    const onMove = vi.fn()
    wrap(<FlowStageControl opportunity={{ id: "o", sale_type_id: "t", flow_stage_id: "s1", flow_snapshot_id: "snap" }} onMove={onMove} />)
    await vi.waitFor(() => expect(screen.queryByText("Site Visit")).toBeNull())
    await userEvent.click((await screen.findByText("Qualified")).closest("li"))
    expect(onMove).toHaveBeenCalledWith("s2")
  })
})
