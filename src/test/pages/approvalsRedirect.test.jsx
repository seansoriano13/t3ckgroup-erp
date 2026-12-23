import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "../support";
import { MemoryRouter, Routes, Route } from "react-router";
import ApprovalsRedirect from "../../pages/approvals/index";
import * as AuthContext from "../../context/AuthContext";

/**
 * /approvals (#1513, #1529): every answer goes through the approval engine, so the Approval Center opens on All.
 * Anyone can be asked at a Group Task (its Evaluator) or a Transmittal (its staff), so everyone lands there.
 */
describe("ApprovalsRedirect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderRedirect(user) {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user, isAuthLoading: false });
    return renderWithProviders(
      <MemoryRouter initialEntries={["/approvals"]}>
        <Routes>
          <Route path="/approvals" element={<ApprovalsRedirect />} />
          <Route path="/approvals/all" element={<div>All Approvals Page</div>} />
          <Route path="/" element={<div>Dashboard Root</div>} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it.each([
    ["a Department Head", { id: "h1", isHead: true }],
    ["HR", { id: "hr1", accessRights: { hr: "full" } }],
    ["an IPAS approver", { id: "a1", isIpasApprover: true }],
    ["someone on the Final Acquire list", { id: "f1", isFinalAcquire: true }],
    ["a Purchase Request approver", { id: "g1", isRequestApprover: true }],
    ["anyone else", { id: "e1" }],
  ])("opens the Approval Center on All for %s", async (_who, user) => {
    renderRedirect(user);
    expect(await screen.findByText("All Approvals Page")).toBeInTheDocument();
  });
});
