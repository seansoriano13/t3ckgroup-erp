import { supabase } from "../lib/supabase";
import { systemAuditLogService } from "./systemAuditLogService";
import { COMMISSION_FINAL_APPROVERS_LIST, COMMISSION_MANAGEMENT_LIST, IPAS_PAYERS_LIST, IPAS_SIGNER_LISTS, REQUEST_APPROVERS_LIST } from "../constants/ipas";
import { ACCREDITATION_APPROVERS_LIST } from "../constants/accreditation";
import { TRANSMITTAL_STAFF_LIST, TRANSMITTAL_STAFF_LISTS } from "../constants/transmittals";
import { manilaToday } from "../lib/manilaDate";
import { holdsOn } from "../utils/commissionHolders";

async function prepareEmailForSave(email, currentEmployeeId = null) {
  if (!email) return null;
  const cleanEmail = email.trim();
  let query = supabase
    .from("employees")
    .select("id, email, is_deleted")
    .eq("email", cleanEmail);

  if (currentEmployeeId) {
    query = query.neq("id", currentEmployeeId);
  }

  const { data: existingRows, error } = await query;
  if (error) {
    throw new Error("Unable to verify if email is already in use. Please try again.");
  }
  if (!existingRows || existingRows.length === 0) {
    return cleanEmail;
  }

  const activeExisting = existingRows.find((row) => !row.is_deleted);
  if (activeExisting) {
    throw new Error(`An active employee with the email "${cleanEmail}" already exists.`);
  }

  // If we found rows with this exact email that are soft-deleted, archive their email so the new active employee can be created cleanly
  const deletedExisting = existingRows.filter((row) => row.is_deleted);
  for (const delEmp of deletedExisting) {
    const baseEmail = delEmp.email?.split("#deleted_")[0] || delEmp.email;
    const archivedEmail = `${baseEmail}#deleted_${Date.now()}_${delEmp.id.toString().slice(0, 4)}`;
    await supabase
      .from("employees")
      .update({
        email: archivedEmail,
        updated_at: new Date().toISOString(),
      })
      .eq("id", delEmp.id);
  }

  return cleanEmail;
}

/**
 * The form's changes of Access Groups on an existing employee (#1836): only the ones it added and
 * removed, so a change somebody else made meanwhile stays. The database refuses who may not.
 */
async function saveGroupChanges(employeeId, { addGroupIds = [], removeGroupIds = [] }) {
  if (addGroupIds.length === 0 && removeGroupIds.length === 0) return;

  const { error } = await supabase.rpc("access_change_person_groups", {
    p_employee: employeeId,
    p_add: addGroupIds,
    p_remove: removeGroupIds,
  });
  if (error) throw error;
}

/**
 * Where the employee stands on the IPAS sign-off lists (#242, #247):
 *   isIpasSigner    on any list and no other access reads the IPAS for them
 *                   (Purchasing access, Finance access or Super Admin already
 *                   do), so the navigation shows IPAS
 *   isIpasApprover  on any sign-off list (section 1 or 3 Approved, section 7's
 *                   Received, Noted, Checked or Approved), whatever else they
 *                   hold: a Super Admin signs only when on a list, so this is
 *                   what puts the Approval Center's IPAS queue in front of them
 * A failure reads as "no": the lists are a convenience for the navigation, never
 * the gate (the database is).
 */
async function ipasListMembership(employee) {
  const none = {
    isIpasSigner: false,
    isIpasApprover: false,
    isIpasPayer: false,
    isTransmittalStaff: false,
    isTransmittalWarehouse: false,
    isTransmittalCheckBy: false,
    isTransmittalTechnical: false,
    isRequestApprover: false,
    isCommissionManagement: false,
    isCommissionFinalApprover: false,
    isAccreditationApprover: false,
  };
  try {
    const { data, error } = await supabase.from("ipas_signer_lists").select("list_key").eq("employee_id", employee.id);
    if (error) return none;
    // The Transmittal staff lists (#252) read Transmittals, not the IPAS: a
    // member of only those is not an IPAS signer.
    const keys = (data || []).map((row) => row.list_key);
    // The Payers list (#1223) reads nothing and signs nothing: it is not an IPAS sign-off list. Nor are
    // the Request approver list, the two Commission lists (#1612, #1901) or the Accreditation approvers (#1550),
    // who read the application they approve, never the IPAS.
    const otherLists = [...TRANSMITTAL_STAFF_LISTS, IPAS_PAYERS_LIST, REQUEST_APPROVERS_LIST, COMMISSION_MANAGEMENT_LIST, COMMISSION_FINAL_APPROVERS_LIST, ACCREDITATION_APPROVERS_LIST];
    const ipasKeys = keys.filter((key) => !otherLists.includes(key));
    const readsAnyway = employee.has_purchasing_flow || employee.has_finance_flow || employee.has_logistics_flow || employee.is_super_admin;
    return {
      isIpasSigner: !readsAnyway && ipasKeys.length > 0,
      isIpasPayer: keys.includes(IPAS_PAYERS_LIST),
      isIpasApprover: ipasKeys.some((key) => IPAS_SIGNER_LISTS.includes(key)),
      isTransmittalStaff: keys.some((key) => TRANSMITTAL_STAFF_LISTS.includes(key)),
      // On the Transmittal Warehouse list (#255): the Warehouse list.
      isTransmittalWarehouse: keys.includes(TRANSMITTAL_STAFF_LIST.WAREHOUSE),
      // On the Check by list: the Approval Center's Transmittal queue.
      isTransmittalCheckBy: keys.includes(TRANSMITTAL_STAFF_LIST.CHECK_BY),
      isTransmittalTechnical: keys.includes(TRANSMITTAL_STAFF_LIST.TECHNICAL),
      // On the Request approver list (#1495): the Approval Center's Purchase Requests tab.
      isRequestApprover: keys.includes(REQUEST_APPROVERS_LIST),
      // On the Commission Management list (#1612): the Commission Releases tab.
      isCommissionManagement: keys.includes(COMMISSION_MANAGEMENT_LIST),
      // A Commission Final Approver (#1901): reads every commission figure, and is asked in the Approval Center.
      isCommissionFinalApprover: keys.includes(COMMISSION_FINAL_APPROVERS_LIST),
      // On the Accreditation approver list (#1550): asked in the Approval Center.
      isAccreditationApprover: keys.includes(ACCREDITATION_APPROVERS_LIST),
    };
  } catch {
    return none;
  }
}

/**
 * Is the employee on the Costing Matrix's Final Acquire list (#270)? That list decides the Bid Decision
 * (#320), so it puts the Approval Center's Bid Decisions queue in front of them. A failure reads as "no":
 * this is a convenience for the navigation, never the gate (the database is).
 */
async function onFinalAcquireList(employee) {
  try {
    const { data, error } = await supabase
      .from("costing_signer_lists")
      .select("list_key")
      .eq("employee_id", employee.id)
      .eq("list_key", "final_acquire");
    return !error && (data || []).length > 0;
  } catch {
    return false;
  }
}

/**
 * Does the employee hold an Operations Commission Position today, company-wide or on some SOR (#1614)? They tick Project
 * Completion, from the Commission Dashboard. A failure reads as "no": a convenience for the navigation, never the gate.
 */
async function holdsOperationsPosition(employee) {
  try {
    const { data, error } = await supabase
      .from("commission_position_holders")
      .select("starts_on, ends_on, position:commission_positions(department:commission_departments(key))")
      .eq("employee_id", employee.id);
    const today = manilaToday();
    return !error && (data || []).some((row) => row.position?.department?.key === "operations"
      && holdsOn({ startsOn: row.starts_on, endsOn: row.ends_on }, today));
  } catch {
    return false;
  }
}

/**
 * Is the employee the Technical in-charge of at least one S0 Evaluation (#908, spec #907 decision 10)? They get the
 * Technical entry in the menu. The RRD and IOE team lists are retired. A failure reads as "no": this is a convenience
 * for the navigation, never the gate (the database is).
 */
async function onTechnicalInchargeSomewhere(employee) {
  try {
    const { data, error } = await supabase.from("costing_matrices").select("id").eq("technical_incharge_id", employee.id).limit(1);
    return !error && (data || []).length > 0;
  } catch {
    return false;
  }
}

/**
 * Is the employee the Compliance Officer of at least one S0 Evaluation (#1582)? They get the Technical entry in the
 * menu, where their S0 Evaluations are listed. A failure reads as "no": a convenience for the navigation, never the gate.
 */
async function complianceOfficerSomewhere(employee) {
  try {
    const { data, error } = await supabase.from("costing_matrices").select("id").eq("compliance_officer_id", employee.id).limit(1);
    return !error && (data || []).length > 0;
  } catch {
    return false;
  }
}

/**
 * Is the employee on the Evaluation list, the people who approve an S0 Evaluation? They get the Technical entry in
 * the menu, where the evaluations waiting for approval are. A failure reads as "no": this is a convenience for the
 * navigation, never the gate (the database is).
 */
async function onEvaluationList(employee) {
  try {
    const { data, error } = await supabase
      .from("costing_signer_lists")
      .select("list_key")
      .eq("employee_id", employee.id)
      .eq("list_key", "evaluation");
    return !error && (data || []).length > 0;
  } catch {
    return false;
  }
}

/**
 * Does the caller read a standalone S0 Evaluation (#966): started it, or named on it, or reads them all? They then
 * get the S0 Evaluation page, which lists only what they read. A failure reads as "no": the database is the gate.
 */
async function readsStandaloneEvaluation() {
  try {
    const { data, error } = await supabase.rpc("costing_standalone_anywhere");
    return !error && data === true;
  } catch {
    return false;
  }
}

/**
 * Does the signed-in caller see the money side of at least one Costing Matrix (a Super Admin, Purchasing,
 * or on any SOR's Deal Team)? They then get the Bid Decisions queue and the Costing Matrix page, which list
 * only their own SORs. A failure reads as "no": the database is the gate.
 */
async function costingOpenAnywhere() {
  try {
    const { data, error } = await supabase.rpc("costing_is_open_anywhere");
    return !error && data === true;
  } catch {
    return false;
  }
}

/**
 * A call sign as the database stores it (#247): trimmed, and null when blank.
 * The column refuses an empty or padded string, and an unset call sign is null
 * so any number of people can have none (the unique index is where it's set).
 */
export function cleanCallSign(value) {
  const text = typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
  return text === "" ? null : text;
}

/**
 * The Edit Employee form holds the balances it loaded when it opened. A leave
 * approved or withdrawn after that moves the real balance, so saving the
 * loaded number again would undo it. A balance HR did not change is left out
 * of the save; one HR changed is sent as typed.
 */
export function dropUnchangedBalances(payload, loaded) {
  if (!loaded) return payload;
  const next = { ...payload };
  for (const key of ["sil_hours_balance", "offset_hours_balance"]) {
    if (next[key] === undefined) continue;
    if ((parseFloat(next[key]) || 0) === (parseFloat(loaded[key]) || 0)) delete next[key];
  }
  return next;
}

/** The employee read failed for a reason other than "no such employee". */
export class EmployeeLookupError extends Error {
  constructor(cause) {
    super(cause?.message || "The employee record could not be read.");
    this.name = "EmployeeLookupError";
    this.code = cause?.code;
    this.cause = cause;
  }
}

/**
 * The signed-in person's rights and levels, or null when they could not be
 * read: the permission helper then answers from the old switches, so a failed
 * call locks nobody out (ADR 0064).
 */
async function myAccessRights() {
  try {
    const { data, error } = await supabase.rpc("my_access");
    return error ? null : (data ?? null);
  } catch {
    return null;
  }
}

export const employeeService = {
  async getEmployeeByEmail(email) {
    const { data, error } = await supabase
      .from("employees")
      .select("*, company:companies(id, name)")
      .eq("email", email)
      .neq("is_deleted", true)
      .single();

    if (error) {
      // PGRST116 is the database's answer "no such live employee": not on the
      // list, or deactivated. Only that answer means "not active". Anything
      // else (a statement timeout, a dropped connection, a 5xx) says nothing
      // about the person, so it is thrown and the caller keeps them signed in.
      if (error.code === "PGRST116") return null;
      throw new EmployeeLookupError(error);
    }

    const accessRights = await myAccessRights();
    const ipasLists = await ipasListMembership(data);
    const isFinalAcquire = await onFinalAcquireList(data);
    const isCostingOpen = await costingOpenAnywhere();
    const isStandaloneReader = await readsStandaloneEvaluation();
    const isTechnicalIncharge = await onTechnicalInchargeSomewhere(data);
    const isOnEvaluationList = await onEvaluationList(data);
    const isComplianceOfficer = await complianceOfficerSomewhere(data);
    const isOperationsHolder = await holdsOperationsPosition(data);
    return {
      id: data.id,
      email: data.email,
      name: data.name,
      department: data.department,
      subDepartment: data.sub_department,
      role: data.role,
      accessRights,
      isHead: data.is_head,
      isHr: data.is_hr,
      isSuperAdmin: data.is_super_admin,
      isRoleSimulator: data.is_role_simulator,
      // On an IPAS sign-off list: reads every IPAS, so the nav shows the list.
      isIpasSigner: ipasLists.isIpasSigner,
      isIpasPayer: ipasLists.isIpasPayer,
      // On the section 1 or 3 approval list: the Approval Center's IPAS queue.
      isIpasApprover: ipasLists.isIpasApprover,
      // On a Transmittal staff list (#252): the nav shows Transmittals.
      isTransmittalStaff: ipasLists.isTransmittalStaff,
      // On the Transmittal Warehouse list (#255): the Warehouse list.
      isTransmittalWarehouse: ipasLists.isTransmittalWarehouse,
      // On the Transmittal Check by list: the nav shows the Check by queue.
      isTransmittalCheckBy: ipasLists.isTransmittalCheckBy,
      isTransmittalTechnical: ipasLists.isTransmittalTechnical,
      isRequestApprover: ipasLists.isRequestApprover,
      // The Commission Releases tab (#1614).
      isCommissionManagement: ipasLists.isCommissionManagement,
      isCommissionFinalApprover: ipasLists.isCommissionFinalApprover,
      isOperationsHolder,
      isAccreditationApprover: ipasLists.isAccreditationApprover,
      // On the Costing Matrix's Final Acquire list: decides Bid Decisions (#320).
      isFinalAcquire,
      // Sees the money side of at least one Costing Matrix: Bid Decisions and the Costing Matrix page.
      isCostingOpen,
      // Reads a standalone S0 Evaluation (#966): the nav shows S0 Evaluation.
      isStandaloneReader,
      // Named the Technical in-charge of an S0 Evaluation: the nav shows Technical.
      isTechnicalIncharge,
      // Named the Compliance Officer of an S0 Evaluation (#1582): the nav shows Technical, where their S0 Evaluations are.
      isComplianceOfficer,
      // On the Evaluation list: the nav shows Technical, where the evaluations waiting for approval are.
      isOnEvaluationList,
      // The What's New popup's seen flag lives on the account, so a new browser stays quiet (#1041).
      lastSeenChangelogVersion: data.last_seen_changelog_version ?? null,
      isIssuedPassword: !!data.is_issued_password,
      hiddenNavKeys: data.hidden_nav_keys || [],
      canManageLeaves: data.can_manage_leaves,
      canEditSalesFlows: !!data.can_edit_sales_flows,
      signaturePath: data.signature_path || null,
      avatarPath: data.avatar_path || null,
      dashboardBannerPath: data.dashboard_banner_path || null,
      dashboardQuote: data.dashboard_quote || null,
      has_sales_flow: data.has_sales_flow,
      has_task_flow: data.has_task_flow,
      // Coerced: a frontend running ahead of 0054 gets undefined from `select("*")`,
      // and the flag grants nothing until a Super Admin turns it on anyway.
      has_purchasing_flow: !!data.has_purchasing_flow,
      has_finance_flow: !!data.has_finance_flow,
      has_logistics_flow: !!data.has_logistics_flow,
      call_sign: data.call_sign ?? null,
      has_retail_access: !!data.has_retail_access,
      has_bug_report_access: !!data.has_bug_report_access,
      offset_hours_balance: data.offset_hours_balance || 0,
      employment_status: data.employment_status || null,
      sil_hours_balance: data.sil_hours_balance || 0,
      companyId: data.company_id || null,
      company: data.company || null,
    };
  },

  async getAllEmployees() {
    const { data, error } = await supabase
      .from("employees")
      .select("*, company:companies(id, name)")
      .neq("is_deleted", true);
    if (error) throw error;

    return data.map((employee) => ({
      id: employee.id,
      email: employee.email,
      name: employee.name,
      department: employee.department,
      subDepartment: employee.sub_department,
      role: employee.role,
      isHead: employee.is_head,
      isHr: employee.is_hr,
      isSuperAdmin: employee.is_super_admin,
      isRoleSimulator: employee.is_role_simulator,
      isIssuedPassword: !!employee.is_issued_password,
      hiddenNavKeys: employee.hidden_nav_keys || [],
      canManageLeaves: employee.can_manage_leaves,
      canEditSalesFlows: !!employee.can_edit_sales_flows,
      signaturePath: employee.signature_path || null,
      avatarPath: employee.avatar_path || null,
      dashboardBannerPath: employee.dashboard_banner_path || null,
      dashboardQuote: employee.dashboard_quote || null,
      has_sales_flow: employee.has_sales_flow,
      has_task_flow: employee.has_task_flow,
      has_purchasing_flow: !!employee.has_purchasing_flow,
      has_finance_flow: !!employee.has_finance_flow,
      has_logistics_flow: !!employee.has_logistics_flow,
      call_sign: employee.call_sign ?? null,
      has_retail_access: !!employee.has_retail_access,
      has_bug_report_access: !!employee.has_bug_report_access,
      offset_hours_balance: employee.offset_hours_balance || 0,
      employment_status: employee.employment_status || null,
      sil_hours_balance: employee.sil_hours_balance || 0,
      companyId: employee.company_id || null,
      company: employee.company || null,
    }));
  },

  async getAllCategories() {
    const { data, error } = await supabase.from("categories").select("*");
    if (error) throw error;

    return data.map((category) => ({
      id: category.id,
      createdAt: category.created_at,
      categoryId: category.category_id,
      description: category.description,
      department: category.department,
      subDepartment: category.sub_department,
    }));
  },

  async createCategory(categoryData) {
    const { data, error } = await supabase
      .from("categories")
      .insert([
        {
          category_id: categoryData.categoryId,
          description: categoryData.description,
          department: categoryData.department,
          sub_department: categoryData.subDepartment,
          updated_at: new Date().toISOString(),
          updated_by: categoryData?.updatedBy || null,
        },
      ])
      .select()
      .single();

    if (error) throw error;
    systemAuditLogService.addSystemEvent(
      "CATEGORY",
      data.id,
      `Category "${data.description}" was created (${data.department || ""}).`,
      { event: "CATEGORY_CREATED", categoryId: data.id },
      categoryData.updatedBy || null,
    ).catch(console.error);
    return data;
  },

  async updateCategory(id, categoryData, actorId = null) {
    const { data, error } = await supabase
      .from("categories")
      .update({
        description: categoryData.description,
        department: categoryData.department,
        sub_department: categoryData.subDepartment,
        updated_at: new Date().toISOString(),
        updated_by: actorId || categoryData?.updatedBy || null,
      })
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;
    systemAuditLogService.addSystemEvent(
      "CATEGORY",
      id,
      `Category "${data.description}" was updated.`,
      { event: "CATEGORY_UPDATED", categoryId: id },
      actorId || categoryData.updatedBy || null,
    ).catch(console.error);
    return data;
  },

  async isCategoryInUse(categoryId) {
    const { data, error } = await supabase
      .from("tasks")
      .select("id")
      .eq("category_id", categoryId)
      .limit(1);

    if (error) throw error;
    return Array.isArray(data) && data.length > 0;
  },

  async deleteCategory(id, actorId = null) {
    const { error } = await supabase.from("categories").delete().eq("id", id);
    if (error) throw error;
    systemAuditLogService.addSystemEvent(
      "CATEGORY",
      id,
      `A task category was deleted.`,
      { event: "CATEGORY_DELETED", categoryId: id },
      actorId || null,
    ).catch(console.error);
    return true;
  },

  async createEmployee(employeeData) {
    const cleanEmail = await prepareEmailForSave(employeeData.email);
    // The employee and their Access Groups together, or neither (#1836). The old
    // switches are filled from the groups by the database.
    const { data: id, error: createError } = await supabase.rpc("access_create_employee", {
      p_employee: {
        email: cleanEmail,
        name: employeeData.name,
        department: employeeData.department,
        sub_department: employeeData.subDepartment,
        role: employeeData.role,
        is_head: !!employeeData.isHead,
        call_sign: cleanCallSign(employeeData.call_sign),
        hidden_nav_keys: employeeData.hiddenNavKeys || [],
        employment_status: employeeData.employment_status || null,
        sil_hours_balance: employeeData.sil_hours_balance || 0,
        offset_hours_balance: employeeData.offset_hours_balance || 0,
        company_id: employeeData.companyId || null,
        updated_at: new Date().toISOString(),
        updated_by: employeeData?.updatedBy || null,
      },
      p_groups: employeeData.groupIds ?? [],
    });
    if (createError) throw createError;

    const { data, error } = await supabase.from("employees").select("*").eq("id", id).single();
    if (error) throw error;
    systemAuditLogService.addSystemEvent(
      "EMPLOYEE",
      data.id,
      `Employee "${data.name}" was created (${data.department || ""} ${data.sub_department ? `/ ${data.sub_department}` : ""}).`,
      { event: "EMPLOYEE_CREATED", employeeId: data.id },
      employeeData.updatedBy || null,
    ).catch(console.error);
    return data;
  },

  async updateEmployee(id, employeeData, actorId = null) {
    const cleanEmail = await prepareEmailForSave(employeeData.email, id);

    const { data: before, error: beforeErr } = await supabase
      .from("employees")
      .select("employment_status, sil_hours_balance, offset_hours_balance")
      .eq("id", id)
      .single();
    if (beforeErr) throw beforeErr;

    // First, so a refused change of access saves nothing at all.
    await saveGroupChanges(id, employeeData);

    const { data, error } = await supabase
      .from("employees")
      .update({
        email: cleanEmail,
        name: employeeData.name,
        department: employeeData.department,
        sub_department: employeeData.subDepartment,
        role: employeeData.role,
        is_head: employeeData.isHead,
        // Only touched when the caller says so: HR and Super Admins set it
        // (the database keeps it as it was for anyone else).
        call_sign: employeeData.call_sign !== undefined ? cleanCallSign(employeeData.call_sign) : undefined,
        hidden_nav_keys: employeeData.hiddenNavKeys !== undefined ? employeeData.hiddenNavKeys : undefined,
        employment_status: employeeData.employment_status || null,
        sil_hours_balance: employeeData.sil_hours_balance !== undefined ? employeeData.sil_hours_balance : undefined,
        offset_hours_balance: employeeData.offset_hours_balance !== undefined ? employeeData.offset_hours_balance : undefined,
        company_id: employeeData.companyId !== undefined ? (employeeData.companyId || null) : undefined,
        updated_at: new Date().toISOString(),
        updated_by: actorId || employeeData?.updatedBy || null,
      })
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;

    const diffs = [];
    if ((before.employment_status || null) !== (data.employment_status || null)) {
      diffs.push(`employment status changed from "${before.employment_status || "—"}" to "${data.employment_status || "—"}"`);
    }
    if (parseFloat(before.sil_hours_balance || 0) !== parseFloat(data.sil_hours_balance || 0)) {
      diffs.push(`SIL balance changed from ${before.sil_hours_balance || 0} to ${data.sil_hours_balance || 0} hrs`);
    }
    if (parseFloat(before.offset_hours_balance || 0) !== parseFloat(data.offset_hours_balance || 0)) {
      diffs.push(`offset balance changed from ${before.offset_hours_balance || 0} to ${data.offset_hours_balance || 0} hrs`);
    }

    systemAuditLogService.addSystemEvent(
      "EMPLOYEE",
      id,
      diffs.length
        ? `Employee "${data.name}" profile was updated: ${diffs.join("; ")}.`
        : `Employee "${data.name}" profile was updated.`,
      { event: "EMPLOYEE_UPDATED", employeeId: id, hasBalanceOrStatusChange: diffs.length > 0 },
      actorId || employeeData.updatedBy || null,
    ).catch(console.error);
    return data;
  },

  /** The employee's leave balances as stored right now, for forms that must not act on a cached copy. */
  async getLeaveBalances(id) {
    const { data, error } = await supabase
      .from("employees")
      .select("offset_hours_balance, sil_hours_balance")
      .eq("id", id)
      .single();
    if (error) throw error;
    return data;
  },

  async getEmployeeAvatarPaths() {
    const { data, error } = await supabase
      .from("employees")
      .select("id, avatar_path")
      .neq("is_deleted", true);
    if (error) throw error;
    return data; // [{ id, avatar_path }]
  },

  async deleteEmployee(id, actorId = null) {
    const { data: emp, error: fetchErr } = await supabase
      .from("employees")
      .select("email, name")
      .eq("id", id)
      .single();

    if (fetchErr) throw fetchErr;

    const currentEmail = emp?.email || "";
    const baseEmail = currentEmail.split("#deleted_")[0];
    const archivedEmail = `${baseEmail}#deleted_${Date.now()}`;

    const { error } = await supabase
      .from("employees")
      .update({
        email: archivedEmail,
        is_deleted: true,
        updated_at: new Date().toISOString(),
        updated_by: actorId,
      })
      .eq("id", id);
    if (error) throw error;
    systemAuditLogService.addSystemEvent(
      "EMPLOYEE",
      id,
      "Employee account was deactivated (soft-deleted).",
      { event: "EMPLOYEE_DELETED", employeeId: id },
      actorId || null,
    ).catch(console.error);
    return true;
  },

  async updateSelfPreferences(id, preferences) {
    const payload = {
      updated_at: new Date().toISOString(),
    };

    if (Object.prototype.hasOwnProperty.call(preferences, "avatarPath")) {
      payload.avatar_path = preferences.avatarPath || null;
    }
    if (Object.prototype.hasOwnProperty.call(preferences, "dashboardBannerPath")) {
      payload.dashboard_banner_path = preferences.dashboardBannerPath || null;
    }
    if (Object.prototype.hasOwnProperty.call(preferences, "dashboardQuote")) {
      payload.dashboard_quote = preferences.dashboardQuote || null;
    }

    const { data, error } = await supabase
      .from("employees")
      .update(payload)
      .eq("id", id)
      .select("*")
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error("Could not save. Reload the page and try again.");
    return data;
  },
};
