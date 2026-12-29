import { manilaToday } from "@/lib/manilaDate.js";
import PageLoading from "@/components/ui/PageLoading";
import { useState, useMemo } from "react";
import { usePaging } from "@/hooks/usePaging";
import { TablePager } from "@/components/ui/TablePager";
import QueryError from "@/components/ui/QueryError";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dropUnchangedBalances, employeeService } from "../../../services/employeeService";
import { companyService, matchesCompanyFilter } from "../../../services/companyService";
import ProtectedRoute from "../../../components/ProtectedRoute.jsx";
import toast from "react-hot-toast";
import { useAuth } from "../../../context/AuthContext";
import HRCategoriesConfig from "../../../components/HRCategoriesConfig.jsx";
import { UserPlus, Plus, Edit, Trash2, Shield, KeyRound, Users, Copy } from "lucide-react";
import { passwordService } from "../../../services/passwordService";
import { Dialog, DialogContent } from "../../../components/ui/dialog";
import PageShell from "../../../components/ui/PageShell";
import EmptyState from "../../../components/ui/EmptyState";
import StatusBadge from "../../../components/StatusBadge";
import TabGroup from "../../../components/ui/TabGroup";
import { SelectField } from "@/components/ui/SelectField";
import HighlightText from "../../../components/HighlightText";
import Avatar from "@/components/Avatar";
import { useEmployeeAvatarMap } from "../../../hooks/useEmployeeAvatarMap";
import { Button } from "@/components/ui/button";
import HRFormModal from "../../../components/hr/HRFormModal";
import EmployeeForm from "../../../components/hr/EmployeeForm";
import { useAccessOverview, useGroupRefusals } from "@/components/access/useAccess";
import { accessKeys } from "@/components/access/accessKeys";
import EmployeeFilterBar from "../../../components/hr/EmployeeFilterBar";
import FilterBar from "../../../components/ui/FilterBar";
import { confirmActionToast, confirmDeleteToast } from "../../../components/ui/CustomToast";
import { silService } from "../../../services/silService";
import { offsetService } from "../../../services/offsetService";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useIsPhone } from "@/hooks/useScreenBand";
import { getPermissionContext } from "../../../utils/permissions";
import { isSuperAdminRow, isHrRow, canManageLeavesRow } from "../../../utils/personAccess";

/** Super Admins only: copies the employee UUID so it never has to be shown. */
function CopyIdButton({ id, className = "", iconOnPhone = false }) {
  const copy = async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      toast.success("Employee ID copied.");
    } catch {
      toast.error("Could not copy the ID.");
    }
  };
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={copy}
      title="Copy ID"
      className={`text-muted-foreground hover:text-foreground ${className}`}
    >
      {/* In the window header on a phone only the icon shows, so "Copy ID" is not cut by the buttons beside it. */}
      <Copy /> <span className={iconOnPhone ? "max-sm:sr-only" : undefined}>Copy ID</span>
    </Button>
  );
}

// The Actions column stays in view while the rest of the table scrolls.
const STICKY_ACTIONS = "sticky right-0 z-[1] text-right";
// Balances and Role Flags only fit from 1600px; below that they live in the Edit window.
const WIDE_ONLY = "hidden min-[1600px]:table-cell";
// Its own column from 1440 to 1599px; from 1600px it sits under the department (the page does not get wider).
const SUB_DEPT_COLUMN = "hidden min-[1440px]:max-[1599.98px]:table-cell";
// Hidden from 768 to 1023px only: the phone cards and laptops still show it.
const TABLET_HIDDEN = "md:max-lg:hidden";

export default function EmployeeManagement() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState("employees");
  const [categoryAddOpen, setCategoryAddOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [deptFilter, setDeptFilter] = useState("ALL");
  const [subDeptFilter, setSubDeptFilter] = useState("ALL");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [roleFlagFilter, setRoleFlagFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [companyFilter, setCompanyFilter] = useState("ALL"); // company id, "ALL", or "NONE"
  const [sortBy, setSortBy] = useState("NAME_ASC");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState(null);
  const avatarMap = useEmployeeAvatarMap();
  const resolvedAvatars = useMemo(
    () => Object.fromEntries(avatarMap),
    [avatarMap],
  );

  const { data: employees = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["allEmployees"],
    queryFn: () => employeeService.getAllEmployees(),
  });

  const { data: companies = [] } = useQuery({
    queryKey: ["companies"],
    queryFn: () => companyService.getCompanies(),
  });

  // Derived option lists
  const uniqueDepts = useMemo(
    () =>
      [...new Set(employees.map((e) => e.department).filter(Boolean))].sort(),
    [employees],
  );
  const uniqueSubDepts = useMemo(() => {
    const base =
      deptFilter === "ALL"
        ? employees
        : employees.filter((e) => e.department === deptFilter);
    return [
      ...new Set(base.map((e) => e.subDepartment).filter(Boolean)),
    ].sort();
  }, [employees, deptFilter]);
  const uniqueRoles = useMemo(
    () => [...new Set(employees.map((e) => e.role).filter(Boolean))].sort(),
    [employees],
  );
  const uniqueStatuses = useMemo(
    () => [...new Set(employees.map((e) => e.employment_status).filter(Boolean))].sort(),
    [employees],
  );

  const filteredEmployees = useMemo(() => {
    const q = searchTerm.toLowerCase();
    let list = employees.filter(
      (emp) =>
        emp.name?.toLowerCase().includes(q) ||
        emp.email?.toLowerCase().includes(q),
    );

    if (deptFilter !== "ALL")
      list = list.filter((e) => e.department === deptFilter);
    if (subDeptFilter !== "ALL")
      list = list.filter((e) => e.subDepartment === subDeptFilter);
    if (roleFilter !== "ALL") list = list.filter((e) => e.role === roleFilter);
    if (statusFilter !== "ALL") list = list.filter((e) => e.employment_status === statusFilter);
    list = list.filter((e) => matchesCompanyFilter(e.companyId, companyFilter));
    if (roleFlagFilter !== "ALL") {
      list = list.filter((e) => {
        if (roleFlagFilter === "SUPER_ADMIN") return isSuperAdminRow(e);
        if (roleFlagFilter === "HR") return isHrRow(e);
        if (roleFlagFilter === "HEAD") return e.isHead;
        if (roleFlagFilter === "LEAVE_MANAGER") return canManageLeavesRow(e);
        if (roleFlagFilter === "STANDARD")
          return !isSuperAdminRow(e) && !isHrRow(e) && !e.isHead && !canManageLeavesRow(e);
        return true;
      });
    }

    if (sortBy === "NAME_ASC")
      list = [...list].sort((a, b) =>
        (a.name || "").localeCompare(b.name || ""),
      );
    else if (sortBy === "NAME_DESC")
      list = [...list].sort((a, b) =>
        (b.name || "").localeCompare(a.name || ""),
      );
    else if (sortBy === "DEPT")
      list = [...list].sort((a, b) =>
        (a.department || "").localeCompare(b.department || ""),
      );

    return list;
  }, [
    employees,
    searchTerm,
    deptFilter,
    subDeptFilter,
    roleFilter,
    statusFilter,
    companyFilter,
    roleFlagFilter,
    sortBy,
  ]);
  const paging = usePaging(filteredEmployees);

  const filterSetters = {
    searchTerm: setSearchTerm,
    deptFilter: setDeptFilter,
    subDeptFilter: setSubDeptFilter,
    roleFilter: setRoleFilter,
    roleFlagFilter: setRoleFlagFilter,
    statusFilter: setStatusFilter,
    companyFilter: setCompanyFilter,
    sortBy: setSortBy,
  };
  const setFilter = (key, value) => filterSetters[key](value);
  const clearFilters = () => {
    setSearchTerm("");
    setDeptFilter("ALL");
    setSubDeptFilter("ALL");
    setRoleFilter("ALL");
    setRoleFlagFilter("ALL");
    setStatusFilter("ALL");
    setCompanyFilter("ALL");
    setSortBy("NAME_ASC");
  };
  const companyOptions = [
    { value: "ALL", label: "All companies" },
    { value: "NONE", label: "No company set" },
    ...companies.map((c) => ({ value: c.id, label: c.name })),
  ];

  const deleteMutation = useMutation({
    mutationFn: (id) => employeeService.deleteEmployee(id, user?.id || null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      toast.success("Employee deleted.");
    },
    onError: (err) => toast.error(err.message || "Could not delete the employee."),
  });

  const handleDelete = (id) => {
    confirmDeleteToast(
      "Delete employee?",
      "Are you sure you want to delete this employee? This action cannot be undone.",
      () => deleteMutation.mutate(id),
    );
  };

  // Settings > Approvers links a head or HR person here (`?employee=<id>`): their Edit window opens until it is closed.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedEmployee = employees.find((e) => e.id === searchParams.get("employee"));
  const closeModal = () => {
    setIsModalOpen(false);
    if (searchParams.has("employee")) {
      setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete("employee"); return next; }, { replace: true });
    }
  };

  const handleEdit = (employee) => {
    setEditingEmployee(employee);
    setIsModalOpen(true);
  };

  const handleAddNew = () => {
    setEditingEmployee(null);
    setIsModalOpen(true);
  };

  const reissueMutation = useMutation({
    mutationFn: (employeeId) => passwordService.reissuePassword(employeeId),
    onSuccess: (password, employeeId) => {
      const emp = employees.find((e) => e.id === employeeId);
      toast.success(
        `New password for ${emp?.name || "this employee"}: ${password}\nShown once — copy it now.`,
        { duration: Infinity },
      );
    },
    onError: (err) => toast.error(err.message || "Failed to reissue password."),
  });

  const handleReissuePassword = (employee) => {
    confirmActionToast(
      "Reissue password?",
      `Issue ${employee.name} a new password? Their current one stops working immediately.`,
      "Reissue",
      "destructive",
      () => reissueMutation.mutate(employee.id),
    );
  };

  const phone = useIsPhone();
  const viewTabs = [
    { value: "employees", label: "Employees" },
    { value: "categories", label: "Categories Config" },
    { value: "leave_config", label: "Leave & Form Config" },
  ];

  return (
    <ProtectedRoute requireHr={true}>
      <PageShell
        // One frame for every tab so the title and tabs stay put when switching (#1372).
        frame="centred"
        title="HR Management"
        description="Manage system access, roles, departments, and task categories."
        action={
          {
            employees: (
              <Button onClick={handleAddNew}>
                <UserPlus size={16} />
                Add Employee
              </Button>
            ),
            categories: (
              <Button onClick={() => setCategoryAddOpen(true)}>
                <Plus size={16} />
                Add Category
              </Button>
            ),
          }[activeTab] ?? null
        }
        tabs={
          phone ? (
            // Full width and 36px tall, like the section picker other pages show on a phone.
            <SelectField
              aria-label="Section"
              options={viewTabs}
              value={activeTab}
              onChange={setActiveTab}
              size="sm"
              containerClassName="w-full"
              className="w-full"
            />
          ) : (
            <TabGroup
              variant="underline"
              tabs={viewTabs}
              activeTab={activeTab}
              onChange={setActiveTab}
              size="md"
            />
          )
        }
        toolbar={
          activeTab === "categories" ? (
            <FilterBar search={{ value: categorySearch, onChange: setCategorySearch, placeholder: "Search categories…" }} />
          ) : activeTab === "employees" && (
            <EmployeeFilterBar
              filters={{
                searchTerm,
                deptFilter,
                subDeptFilter,
                roleFilter,
                roleFlagFilter,
                statusFilter,
                companyFilter,
                sortBy,
              }}
              onChange={setFilter}
              onClearAll={clearFilters}
              departments={uniqueDepts}
              subDepartments={uniqueSubDepts}
              roles={uniqueRoles}
              statuses={uniqueStatuses}
              companyOptions={companyOptions}
            />
          )
        }
      >
        {activeTab === "employees" ? (
          <div>
            {/* Table brings its own sideways scroll box, so the frame holds no second one. */}
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <Table scrollCue stackOnPhone tableId="hr-employees" className="whitespace-nowrap">
                <TableHeader>
                  <TableRow>
                    <TableHead id="name" phone="title">Name</TableHead>
                    {/* Email and Company make room for Role and Status on a tablet: the email moves under the name. */}
                    <TableHead id="email" phone="meta" className={TABLET_HIDDEN}>Email</TableHead>
                    {/* On a tablet the department moves under the role, so Status keeps its room. */}
                    <TableHead id="department" phone="meta" className={TABLET_HIDDEN}>Department</TableHead>
                    {/* Sub-department only has room from 1440px. From 1600px Balances and Role Flags join, and the page stays the
                        same width, so the sub-department moves under the department instead of pushing Role Flags under Actions. */}
                    <TableHead id="sub-dept" phone="hide" className={SUB_DEPT_COLUMN}>Sub-Dept</TableHead>
                    <TableHead id="role" phone="badge">Role</TableHead>
                    <TableHead id="status" phone="hide">Status</TableHead>
                    <TableHead id="company" phone="hide" className={TABLET_HIDDEN}>Company</TableHead>
                    <TableHead id="balances" phone="hide" className={WIDE_ONLY}>Balances</TableHead>
                    <TableHead id="role-flags" phone="hide" className={WIDE_ONLY}>Role Flags</TableHead>
                    {/* Solid, but the same shade as the rest of the heading row (muted at half over the card), not a darker block. */}
                    <TableHead id="actions" phone="meta" className={`${STICKY_ACTIONS} bg-[color-mix(in_oklab,var(--muted)_50%,var(--card))]`}>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isError ? (
                    <TableRow>
                      <TableCell colSpan={10}>
                        <QueryError title="Employees could not be loaded." onRetry={refetch} />
                      </TableCell>
                    </TableRow>
                  ) : isLoading ? (
                    <TableRow>
                      <TableCell
                        colSpan={10}
                        className="p-0"
                      >
                        <PageLoading label="employees" />
                      </TableCell>
                    </TableRow>
                  ) : filteredEmployees.length > 0 ? (
                    paging.rows.map((emp) => (
                      <TableRow
                        key={emp.id}
                        onClick={() => handleEdit(emp)}
                        className="group cursor-pointer"
                      >
                        <TableCell className="text-sm font-bold text-foreground">
                          {/* The flex sits on an inner box: a flex table cell drifts out of line with its row. */}
                          <div className="flex items-center gap-3">
                            <Avatar employeeId={emp.id}
                              src={resolvedAvatars[emp.id]}
                              name={emp.name}
                              size="md"
                              className="size-8 shrink-0"
                            />
                            <div className="min-w-0 truncate">
                              <p className="font-black text-foreground">
                                <HighlightText
                                  text={emp.name}
                                  search={searchTerm}
                                />
                              </p>
                              <p className="hidden max-w-[14rem] truncate text-xs font-normal text-muted-foreground md:max-lg:block" title={emp.email}>
                                <HighlightText text={emp.email} search={searchTerm} />
                              </p>

                              {/* -ml-2 cancels the button padding so the icon lines up under the name. */}
                              {getPermissionContext(user).isSuperAdmin && emp.id && <CopyIdButton id={emp.id} className="-ml-2" />}
                            </div>
                          </div>
                        </TableCell>
                        {/* Below 1440 the email is clipped so Company never slides under Actions.
                            On a phone card the email wraps instead, so the whole address shows. */}
                        <TableCell
                          className={`text-sm text-muted-foreground max-w-[12rem] truncate min-[1440px]:max-w-none max-md:max-w-none max-md:whitespace-normal max-md:break-all ${TABLET_HIDDEN}`}
                          title={emp.email}
                        >
                          <HighlightText text={emp.email} search={searchTerm} />
                        </TableCell>

                        <TableCell className={`text-sm text-muted-foreground ${TABLET_HIDDEN}`}>
                          <HighlightText
                            text={emp.department || "-"}
                            search={searchTerm}
                          />
                          {emp.subDepartment && (
                            <p className="hidden text-xs min-[1600px]:block">
                              <HighlightText text={emp.subDepartment} search={searchTerm} />
                            </p>
                          )}
                        </TableCell>
                        <TableCell className={`text-sm text-muted-foreground ${SUB_DEPT_COLUMN}`}>
                          <HighlightText
                            text={emp.subDepartment || "-"}
                            search={searchTerm}
                          />
                        </TableCell>
                        {/* On a phone card a long role wraps at the right, so the name beside it is not cut off. */}
                        <TableCell className="text-sm text-foreground font-semibold max-md:max-w-[7rem] max-md:text-right">
                          <HighlightText
                            text={emp.role || "-"}
                            search={searchTerm}
                          />
                          <p className="hidden text-xs font-normal text-muted-foreground md:max-lg:block">
                            <HighlightText text={emp.department || "-"} search={searchTerm} />
                          </p>
                        </TableCell>
                        <TableCell className="text-sm">
                          {emp.employment_status ? (
                            <StatusBadge
                              label={emp.employment_status}
                              theme={
                                emp.employment_status === "Regular"
                                  ? "green"
                                  : emp.employment_status === "Probationary"
                                    ? "amber"
                                    : "blue"
                              }
                            />
                          ) : (
                            <span className="text-muted-foreground text-xs italic">-</span>
                          )}
                        </TableCell>
                        <TableCell className={`text-sm ${TABLET_HIDDEN}`}>
                          {emp.company?.name ? (
                            <span className="text-muted-foreground">{emp.company.name}</span>
                          ) : (
                            <span className="text-amber-11 bg-amber-2 border border-amber-6 px-2 py-1 rounded text-xs font-bold">
                              No company set
                            </span>
                          )}
                        </TableCell>
                        <TableCell className={WIDE_ONLY}>
                          <div className="flex flex-col gap-1">
                            <span className="text-label font-black text-muted-foreground uppercase tracking-widest">
                              SIL: <span className="text-foreground">{emp.sil_hours_balance || 0}h</span>
                            </span>
                            <span className="text-label font-black text-muted-foreground uppercase tracking-widest">
                              OFFSET: <span className="text-foreground">{emp.offset_hours_balance || 0}h</span>
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className={`text-xs ${WIDE_ONLY}`}>
                          <div className="flex gap-1">
                          {isSuperAdminRow(emp) && (
                            <StatusBadge theme="violet"><Shield size={11} /> Super Admin</StatusBadge>
                          )}
                          {isHrRow(emp) && (
                            <StatusBadge theme="blue" label="HR" />
                          )}
                          {emp.isHead && (
                            <StatusBadge theme="amber" label="Head" />
                          )}
                          {canManageLeavesRow(emp) && (
                            <StatusBadge theme="orange" label="Leave Mgr" />
                          )}
                          {!isSuperAdminRow(emp) && !isHrRow(emp) && !emp.isHead && !canManageLeavesRow(emp) && (
                            <StatusBadge theme="mauve" label="Standard" />
                          )}
                          {emp.isIssuedPassword && (
                            <span
                              className="bg-amber-2 text-amber-11 border border-amber-6 px-2.5 py-1 rounded-lg font-black text-label flex items-center gap-1 uppercase tracking-wider"
                              title="Still signed in with an issued password"
                            >
                              <KeyRound size={11} /> Issued Password
                            </span>
                          )}
                          </div>
                        </TableCell>
                        <TableCell label="" className={`${STICKY_ACTIONS} space-x-2 bg-card group-hover:bg-muted`}>
                          {getPermissionContext(user).isSuperAdmin && emp.isIssuedPassword && (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={(e) => { e.stopPropagation(); handleReissuePassword(emp); }}
                              className="rounded-xl bg-amber-2 text-amber-11 border border-transparent hover:border-amber-6 hover:bg-amber-3"
                              title="Reissue Password"
                              aria-label="Reissue Password"
                            >
                              <KeyRound size={15} />
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={(e) => { e.stopPropagation(); handleEdit(emp); }}
                            className="rounded-xl bg-muted text-foreground border border-transparent hover:border-mauve-5 hover:bg-muted/70"
                            title="Edit Employee"
                            aria-label="Edit Employee"
                          >
                            <Edit size={15} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={(e) => { e.stopPropagation(); handleDelete(emp.id); }}
                            className="rounded-xl bg-destructive/10 text-destructive border border-transparent hover:border-destructive/20 hover:bg-destructive/20"
                            title="Delete Employee"
                            aria-label="Delete Employee"
                          >
                            <Trash2 size={15} />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell colSpan={10}>
                        <EmptyState
                          icon={Users}
                          title="No employees found"
                          description="Try a different search or clear the filters."
                        />
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            
            {!isError && !isLoading && filteredEmployees.length > 0 && <TablePager {...paging} noun="employees" />}
            </div>
          </div>
        ) : activeTab === "categories" ? (
          <div>
            <HRCategoriesConfig addOpen={categoryAddOpen} onAddOpenChange={setCategoryAddOpen} searchTerm={categorySearch} />
          </div>
        ) : (
          <div className="space-y-6">
            <div className="rounded-2xl border border-border bg-card p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-foreground">Leave categories</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Leave categories now live in Settings under HR &amp; Schedule.
                </p>
              </div>
              <Button onClick={() => navigate("/settings?tab=hr")}>Open in Settings</Button>
            </div>
          </div>
        )}

        <EmployeeFormModal
          isOpen={isModalOpen || !!linkedEmployee}
          employee={editingEmployee ?? linkedEmployee ?? null}
          onClose={closeModal}
        />
      </PageShell>
    </ProtectedRoute>
  );
}

function EmployeeFormModal({ isOpen, employee, onClose }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isEditing = !!employee;

  const { data: rawCategories = [] } = useQuery({
    queryKey: ["allCategories"],
    queryFn: () => employeeService.getAllCategories(),
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["allEmployees"],
    queryFn: () => employeeService.getAllEmployees(),
  });

  const { data: companies = [] } = useQuery({
    queryKey: ["companies"],
    queryFn: () => companyService.getCompanies(),
  });

  const access = useAccessOverview();
  const refusals = useGroupRefusals(employee?.id ?? null);
  const initialGroupIds = useMemo(
    () => (access.data?.members ?? []).filter((m) => m.employeeId === employee?.id).map((m) => m.groupId),
    [access.data, employee?.id],
  );

  const mutation = useMutation({
    mutationFn: (data) => {
      const payload = { ...data };
      return isEditing
        ? employeeService.updateEmployee(employee.id, dropUnchangedBalances(payload, employee), user?.id || null)
        : employeeService.createEmployee({
          ...payload,
          updatedBy: user?.id || null,
        });
    },
    onSuccess: async (data) => {
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      queryClient.invalidateQueries({ queryKey: accessKeys.all });
      toast.success(isEditing ? "Employee updated." : "Employee added.");
      onClose();

      if (!isEditing && data?.id) {
        try {
          const password = await passwordService.issuePassword(data.id);
          toast.success(
            `Password for ${data.name}: ${password}\nShown once — copy it now.`,
            { duration: Infinity },
          );
        } catch (err) {
          console.error("Failed to issue a password for the new employee:", err);
          toast.error(
            `Employee added, but issuing a sign-in password failed: ${err.message || "unknown error"}`,
          );
        }
      }
    },
    onError: (err) => {
      toast.error(err.message || "Failed to save employee.");
    },
  });

  // Warn (non-blocking) if this save would leave already-approved future leave
  // "unbacked" by the new balance/status — e.g. downgrading to Probationary or
  // zeroing a balance while a future SIL/Offset leave is still APPROVED.
  const handleSubmit = async (data) => {
    if (isEditing && employee) {
      const newSil = parseFloat(data.sil_hours_balance) || 0;
      const newOffset = parseFloat(data.offset_hours_balance) || 0;
      const oldSil = parseFloat(employee.sil_hours_balance) || 0;
      const oldOffset = parseFloat(employee.offset_hours_balance) || 0;
      const statusDowngraded =
        employee.employment_status === "Regular" && data.employment_status !== "Regular";
      const silReduced = newSil < oldSil;
      const offsetReduced = newOffset < oldOffset;

      if (statusDowngraded || silReduced || offsetReduced) {
        try {
          const [silLeaves, offsetLeaves] = await Promise.all([
            silService.getMySilLeaves(employee.id),
            offsetService.getMyOffsetLeaves(employee.id),
          ]);
          const today = manilaToday();
          const approvedFutureSil = silLeaves.filter((l) => l.status === "APPROVED" && l.date >= today);
          const approvedFutureOffset = offsetLeaves.filter((l) => l.status === "APPROVED" && l.date >= today);

          if (approvedFutureSil.length || approvedFutureOffset.length) {
            const parts = [];
            if (approvedFutureSil.length) {
              const hrs = approvedFutureSil.reduce((s, l) => s + (parseFloat(l.hours) || 0), 0);
              parts.push(`${approvedFutureSil.length} approved SIL leave${approvedFutureSil.length > 1 ? "s" : ""} (${hrs} hrs)`);
            }
            if (approvedFutureOffset.length) {
              const hrs = approvedFutureOffset.reduce((s, l) => s + (parseFloat(l.approved_hours ?? l.hours) || 0), 0);
              parts.push(`${approvedFutureOffset.length} approved Offset${approvedFutureOffset.length > 1 ? "s" : ""} (${hrs} hrs)`);
            }

            confirmActionToast(
              "Employee Has Upcoming Approved Leave",
              `${employee.name} still has ${parts.join(" and ")} for a future date. This change won't cancel them. Open Time Off & Overtime if they should be taken back. Save anyway?`,
              "Save Anyway",
              "destructive",
              () => mutation.mutate(data),
            );
            return;
          }
        } catch (err) {
          console.error("Failed to check for conflicting approved leave:", err);
        }
      }
    }
    mutation.mutate(data);
  };

  return (
    <HRFormModal
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? "Edit Employee" : "Add Employee"}
      subtitle={
        isEditing ? (
          <span className="inline-flex items-center gap-2">
            Update details & access
            {getPermissionContext(user).isSuperAdmin && employee.id && <CopyIdButton id={employee.id} iconOnPhone />}
          </span>
        ) : (
          "Define system access & roles"
        )
      }
      icon={isEditing ? Edit : UserPlus}
      formId="employee-form"
      isPending={mutation.isPending}
      submitLabel={isEditing ? "Update Employee" : "Add Employee"}
    >
      {/* The form starts from the groups they are in, so it waits for them. */}
      {access.isLoading || refusals.isLoading ? (
        <PageLoading label="access" />
      ) : access.isError || refusals.isError ? (
        <QueryError title="Access Groups could not be loaded." onRetry={() => { access.refetch(); refusals.refetch(); }} />
      ) : (
        <EmployeeForm
          key={employee ? employee.id : "new-employee"}
          initialData={employee}
          onSubmit={handleSubmit}
          rawCategories={rawCategories}
          rawEmployees={employees}
          rawCompanies={companies}
          accessGroups={access.data.groups}
          initialGroupIds={initialGroupIds}
          groupRefusals={refusals.data}
        />
      )}
    </HRFormModal>
  );
}
