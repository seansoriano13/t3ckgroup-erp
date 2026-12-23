import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import HrVerificationRedirect from "../../pages/approvals/hr-verification/index";
import * as AuthContext from "../../context/AuthContext";

function renderAt(user) {
  vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user, isAuthLoading: false });
  return render(
    <MemoryRouter initialEntries={["/approvals/hr-verification?record=1"]}>
      <Routes>
        <Route path="/approvals/hr-verification" element={<HrVerificationRedirect />} />
        <Route path="/approvals/tasks" element={<div>Task Approvals</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("HR Verification old link (#1321)", () => {
  it("sends HR on to Task Approvals", () => {
    renderAt({ id: "hr", accessRights: { hr: "full" } });
    expect(screen.getByText("Task Approvals")).toBeInTheDocument();
  });

  it("shows the no-access screen to someone without HR access", () => {
    renderAt({ id: "jade" });
    expect(screen.getByText("You don't have access to this page")).toBeInTheDocument();
    expect(screen.getByText(/This page needs HR access/)).toBeInTheDocument();
    expect(screen.queryByText("Task Approvals")).toBeNull();
  });
});
