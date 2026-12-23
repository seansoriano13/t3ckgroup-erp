import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router";
import EmployeeManagement from "@/pages/hr/management/index";
import { renderWithProviders, setupUser } from "@/test/support";
import { makeEmployee, makeHrEmployee, makeSuperAdmin } from "@/test/factories";
import { stubAccessRpc } from "@/test/stubs/accessRpc";

const mockUser = vi.hoisted(() => ({ current: null }));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    user: mockUser.current,
    isAuthLoading: false,
  }),
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc">{`${location.pathname}${location.search}`}</div>;
}

describe("EmployeeManagement", () => {
  beforeEach(() => {
    mockUser.current = makeHrEmployee({ name: "HR Admin" });
    stubAccessRpc({ actorId: mockUser.current.id });
  });

  it("shows role flags as StatusBadge pills with the same words", async () => {
    makeEmployee({ name: "Leave Boss", accessRights: { leave_management: "full" } });
    makeEmployee({ name: "Standard Worker" });

    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>
    );

    const leaveRow = (await screen.findByText("Leave Boss")).closest("tr");
    expect(within(leaveRow).getByText("Leave Mgr")).toBeVisible();
    const standardRow = screen.getByText("Standard Worker").closest("tr");
    expect(within(standardRow).getByText("Standard")).toBeVisible();
    expect(within(standardRow).queryByText("Leave Mgr")).not.toBeInTheDocument();
  });

  it("puts Add Category in the page action slot on the Categories tab and opens the form", async () => {
    const user = setupUser();
    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>
    );

    await user.click(await screen.findByRole("tab", { name: "Categories Config" }));
    const add = await screen.findByRole("button", { name: /Add Category/ });
    // The page action sits in the header, outside the tab body.
    expect(screen.getByTestId("page-body")).not.toContainElement(add);
    await user.click(add);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("filters the table by the Leave Manager role flag and ensures Standard excludes them", async () => {
    const user = setupUser();

    // 1. Create employees with different roles
    makeEmployee({ name: "Leave Boss", accessRights: { leave_management: "full" } });
    makeEmployee({ name: "Standard Worker" });

    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>
    );

    // Initial state: both should be visible
    await waitFor(() => {
      expect(screen.getByText("Leave Boss")).toBeInTheDocument();
      expect(screen.getByText("Standard Worker")).toBeInTheDocument();
    });

    // Open the filter dropdown for Role Flag
    const addFilterBtn = await screen.findByRole("button", { name: /^Filters/ });
    await user.click(addFilterBtn);

    const flagsDropdown = await screen.findByText("All Flags");
    await user.click(flagsDropdown);

    // Select "Leave Manager"
    const leaveManagerOption = await screen.findByRole("button", { name: "Leave Manager" });
    await user.click(leaveManagerOption);

    // Verify only the Leave Manager is shown
    await waitFor(() => {
      expect(screen.getByText("Leave Boss")).toBeInTheDocument();
      expect(screen.queryByText("Standard Worker")).not.toBeInTheDocument();
    });

    // Now switch to "Standard"
    const currentFlagDropdown = await screen.findByText("Leave Manager");
    await user.click(currentFlagDropdown);

    const standardOption = await screen.findByRole("button", { name: "Standard" });
    await user.click(standardOption);

    // Verify only the Standard Worker is shown (Leave Boss is excluded)
    await waitFor(() => {
      expect(screen.getByText("Standard Worker")).toBeInTheDocument();
      expect(screen.queryByText("Leave Boss")).not.toBeInTheDocument();
    });
  });

  it("applies the SIL auto-grant to the input field on promotion and correctly handles edited balances", async () => {
    const user = setupUser();

    makeEmployee({ name: "Probationary Worker", employment_status: "Probationary", sil_hours_balance: 5 });

    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>
    );

    // Wait for data to load
    await waitFor(() => {
      expect(screen.getByText("Probationary Worker")).toBeInTheDocument();
    });

    // Click edit on the employee
    const row = screen.getByText("Probationary Worker").closest("tr");
    const editBtn = within(row).getByTitle("Edit Employee");
    await user.click(editBtn);

    // Form modal opens
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    // Initial SIL balance should be 5
    const silInput = screen.getByRole("spinbutton", { name: /SIL Hours Balance/i });
    expect(silInput).toHaveValue(5);

    // Change status to Regular
    const modal = screen.getByRole("dialog");
    const statusDropdown = await within(modal).findByRole("button", { name: "Probationary" });
    await user.click(statusDropdown);
    const regularOption = await screen.findByRole("button", { name: "Regular" });
    await user.click(regularOption);

    // SIL balance should automatically increase by 40 to 45
    expect(silInput).toHaveValue(45);
    expect(screen.getByText("+40 hrs auto-granted")).toBeInTheDocument();

    // Type a new value, e.g., 50 (simulate HR modifying the balance after grant)
    await user.clear(silInput);
    await user.type(silInput, "50");
    expect(silInput).toHaveValue(50);

    // Toggle back to Probationary
    const newStatusDropdown = await within(modal).findByRole("button", { name: "Regular" });
    await user.click(newStatusDropdown);
    const probOption = await screen.findByRole("button", { name: "Probationary" });
    await user.click(probOption);

    // SIL balance should decrease by 40 to 10
    expect(silInput).toHaveValue(10);
    expect(screen.queryByText("+40 hrs auto-granted")).not.toBeInTheDocument();

    // Toggle to Regular again
    const finalStatusDropdown = await within(modal).findByRole("button", { name: "Probationary" });
    await user.click(finalStatusDropdown);
    const finalRegularOption = await screen.findByRole("button", { name: "Regular" });
    await user.click(finalRegularOption);

    // SIL balance should increase by 40 to 50 again
    expect(silInput).toHaveValue(50);
    expect(screen.getByText("+40 hrs auto-granted")).toBeInTheDocument();

    // Save
    const saveBtn = screen.getByRole("button", { name: "Update Employee" });
    await user.click(saveBtn);

    // Wait for the modal to close and success toast
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Ensure SIL is displayed correctly on the table for the employee
    const silCellText = screen.getByText((content, element) => {
      return element.tagName.toLowerCase() === 'span' && content === '50h';
    });
    expect(silCellText).toBeInTheDocument();
  });

  it("points the leave tab at Settings > HR & Schedule", async () => {
    const user = setupUser();
    renderWithProviders(
      <MemoryRouter initialEntries={["/hr/management"]}>
        <EmployeeManagement />
        <LocationProbe />
      </MemoryRouter>
    );

    await user.click(await screen.findByRole("tab", { name: /Leave & Form Config/i }));
    await user.click(await screen.findByRole("button", { name: /Open in Settings/i }));

    expect(screen.getByTestId("loc")).toHaveTextContent("/settings?tab=hr");
  });

  it("sits on PageShell: Add Employee in the header, underlined tabs, a one-line filter bar", async () => {
    makeEmployee({ name: "Standard Worker" });
    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>
    );

    const header = (await screen.findByRole("heading", { name: /hr\s*management/i })).closest("div").parentElement;
    expect(header).toContainElement(screen.getByRole("button", { name: /add employee/i }));

    const employeesTab = screen.getByRole("tab", { name: "Employees" });
    expect(employeesTab).toHaveAttribute("aria-selected", "true");
    expect(employeesTab.className).toContain("border-b-2");

    expect(await screen.findByRole("button", { name: /^Filters/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add filter/i })).not.toBeInTheDocument();
  });

  it("pages the employee directory with the shared pager", async () => {
    const user = setupUser();
    for (let i = 1; i <= 30; i++) makeEmployee({ name: `Emp ${String(i).padStart(2, "0")}` });

    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Emp 01")).toBeInTheDocument();
    expect(screen.queryByText("Emp 30")).not.toBeInTheDocument();
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /next page/i }));

    expect(await screen.findByText("Emp 30")).toBeInTheDocument();
    expect(screen.queryByText("Emp 01")).not.toBeInTheDocument();
  });

  it("opens Edit when a row is clicked, and marks the required fields", async () => {
    const user = setupUser();
    makeEmployee({ name: "Row Click Worker" });
    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>,
    );
    await user.click(await screen.findByText("Row Click Worker"));
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByText("Full Name").textContent).toContain("*");
    expect(within(modal).getByText("Google Auth Email").textContent).toContain("*");
    expect(within(modal).getByText("Department")).toBeInTheDocument();
    expect(within(modal).getByText("Sub-department")).toBeInTheDocument();
  });

  it("shows Copy ID only to Super Admins, never the UUID", async () => {
    const emp = makeEmployee({ name: "Id Worker" });
    const { unmount } = renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>,
    );
    await screen.findByText("Id Worker");
    expect(screen.queryByText("Copy ID")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(emp.id.slice(0, 8));
    unmount();

    mockUser.current = { ...makeSuperAdmin({ name: "Boss" }), accessRights: { super_admin: "full", hr: "full" } };
    renderWithProviders(
      <MemoryRouter>
        <EmployeeManagement />
      </MemoryRouter>,
    );
    await screen.findByText("Id Worker");
    expect(screen.getAllByText("Copy ID").length).toBeGreaterThan(0);
  });
});
