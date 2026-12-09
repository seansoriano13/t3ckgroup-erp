import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "../support";
import { stubApprovalEngineRpcs } from "../stubs/approvalEngineRpc";
import { MemoryRouter, Routes, Route } from "react-router";
import ApprovalsRedirect from "../../pages/approvals/index";
import * as AuthContext from "../../context/AuthContext";

describe("ApprovalsRedirect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderRedirect(user) {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user,
      isAuthLoading: false,
    });

    return renderWithProviders(
      <MemoryRouter initialEntries={["/approvals"]}>
        <Routes>
          <Route path="/approvals" element={<ApprovalsRedirect />} />
          <Route path="/approvals/tasks" element={<div>Tasks Approval Page</div>} />
          <Route path="/approvals/all" element={<div>All Approvals Page</div>} />
          <Route path="/approvals/ipas" element={<div>IPAS Sign-offs Page</div>} />
          <Route path="/approvals/bid-decisions" element={<div>Bid Decisions Page</div>} />
          <Route path="/approvals/purchase-requests" element={<div>Purchase Request Approvals Page</div>} />
          <Route path="/" element={<div>Dashboard Root</div>} />
        </Routes>
      </MemoryRouter>
    );
  }

  it("redirects Department Head to /approvals/tasks", async () => {
    const user = { id: "h1", isHead: true };
    renderRedirect(user);
    expect(await screen.findByText("Tasks Approval Page")).toBeInTheDocument();
  });

  it("redirects HR user to /approvals/tasks, where HR verification lives", async () => {
    const user = { id: "hr1", isHr: true, isHead: false, isSuperAdmin: false };
    renderRedirect(user);
    expect(await screen.findByText("Tasks Approval Page")).toBeInTheDocument();
  });

  it("sends someone whose only queue is IPAS to the IPAS sign-offs", async () => {
    // An IPAS approver is also asked at the engine's IPAS types (#1518), so the redirect waits for their modes.
    renderRedirect({ id: "a1", isIpasApprover: true });
    expect(await screen.findByText("IPAS Sign-offs Page")).toBeInTheDocument();
  });

  it("keeps the other queues first for someone who has them and is also an IPAS approver", async () => {
    renderRedirect({ id: "h2", isHead: true, isIpasApprover: true });
    expect(await screen.findByText("Tasks Approval Page")).toBeInTheDocument();
  });

  it("sends HR first, then IPAS, when both apply", async () => {
    renderRedirect({ id: "hr2", isHr: true, isIpasApprover: true });
    expect(await screen.findByText("Tasks Approval Page")).toBeInTheDocument();
  });

  it("sends someone on the Final Acquire list, with no other queue, to the Bid Decisions", async () => {
    // Every type's mode is read first (a Group Task's Evaluator and a Transmittal signer are on no list), so the page waits for it.
    stubApprovalEngineRpcs({ actorId: "f1", mode: "off" });
    renderRedirect({ id: "f1", isFinalAcquire: true });
    expect(await screen.findByText("Bid Decisions Page")).toBeInTheDocument();
  });

  it("sends someone on the Purchase Request approver list, with no other queue, to Purchase Requests (spec #1493)", async () => {
    stubApprovalEngineRpcs({ actorId: "g1", mode: "off" });
    renderRedirect({ id: "g1", isRequestApprover: true });
    expect(await screen.findByText("Purchase Request Approvals Page")).toBeInTheDocument();
  });

  it("opens the Approval Center on All once an approver's type is Live (#1513)", async () => {
    stubApprovalEngineRpcs({ actorId: "g1", mode: "live" });
    renderRedirect({ id: "g1", isRequestApprover: true });
    expect(await screen.findByText("All Approvals Page")).toBeInTheDocument();
  });

  it("redirects unauthorized user to /", async () => {
    stubApprovalEngineRpcs({ actorId: "u1", mode: "off" });
    const user = { id: "u1", isHr: false, isHead: false, isSuperAdmin: false };
    renderRedirect(user);
    expect(await screen.findByText("Dashboard Root")).toBeInTheDocument();
  });
});
