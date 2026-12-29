import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { employeeService } from "../../services/employeeService";
import { costingMatrixService } from "../../services/costingMatrixService";
import { DEAL_TEAM_ROLES } from "../../utils/resolvePeople";
import { costingKeys } from "./costingKeys";
import { refusalMessage } from "./gridFormat";
import { isPurchaserRow } from "../../utils/personAccess";

/**
 * Writes from a control of the Costing Matrix grid (a button, not a cell): run it, refresh the
 * matrix, and keep a refusal in words in `notice` for the grid to show above itself. A cell
 * that saves on blur uses `refresh` alone and shows its own refusal beside the cell.
 */
export function useCostingWrites(opportunityId) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  // Resolves once the active queries have refetched, so a caller can drop a value it showed early after it.
  // The S0 Evaluation list sits behind the sheet and shows the same figures, so it refreshes with it (#892).
  const refresh = useCallback(
    () =>
      Promise.all([
        queryClient.refetchQueries({ queryKey: costingKeys.all(opportunityId) }),
        queryClient.invalidateQueries({ queryKey: costingKeys.matrixPage }),
      ]),
    [queryClient, opportunityId],
  );

  const run = useCallback(
    async (work) => {
      setBusy(true);
      setNotice(null);
      try {
        await work();
        await refresh();
      } catch (error) {
        setNotice(refusalMessage(error));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  return { busy, notice, setNotice, run, refresh };
}

/** The ids of an SOR's Deal Team, from the opportunity row. */
export function dealTeamIds(opportunity) {
  const ids = new Set();
  for (const role of Object.values(DEAL_TEAM_ROLES)) {
    for (const column of role.columns) if (opportunity?.[column]) ids.add(opportunity[column]);
  }
  return ids;
}

/** Is the employee in the Technical sub-department? Trimmed and case-insensitive, as the database checks (#908). */
export const isTechnicalEmployee = (employee) => String(employee?.subDepartment ?? "").trim().toLowerCase() === "technical";
/** The Compliance Officer is an Admin employee (#1582), the same trimmed, any-case rule the database checks. */
export const isAdminEmployee = (employee) => String(employee?.subDepartment ?? "").trim().toLowerCase() === "admin";

const NO_HOLDERS = [];

/** The Admin employees, today's Compliance Officer Position Holders first under a heading of their own (#1595). */
function positionHoldersFirst(admins, holderIds) {
  const holders = admins.filter((o) => holderIds.includes(o.value));
  if (holders.length === 0) return admins;
  const others = admins.filter((o) => !holderIds.includes(o.value));
  return [...holders.map((o) => ({ ...o, group: "Position Holder" })), ...others.map((o) => ({ ...o, group: "Others in Admin" }))];
}

/**
 * Who can be named incharge, and what to call them (#268): the Sales in-charge is picked from the
 * SOR's Deal Team and the Purchasing in-charge from people with Purchasing access, which is what
 * the database checks. The Technical in-charge (#909) is picked from the Technical sub-department.
 * Names only; naming someone grants and notifies nothing.
 */
export function useInchargeOptions(opportunity) {
  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: () => employeeService.getAllEmployees(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  // Without the holders the picker is still right, only in plain order.
  const { data: holderIds = NO_HOLDERS } = useQuery({
    queryKey: costingKeys.complianceOfficerHolders(opportunity?.id),
    queryFn: () => costingMatrixService.getComplianceOfficerHolders(opportunity.id),
    enabled: !!opportunity?.id,
    staleTime: 5 * 60_000,
    retry: false,
  });

  return useMemo(() => {
    const team = dealTeamIds(opportunity);
    const option = (e) => ({ value: e.id, label: e.name });
    return {
      salesOptions: employees.filter((e) => team.has(e.id)).map(option),
      purchasingOptions: employees.filter(isPurchaserRow).map(option),
      technicalOptions: employees.filter(isTechnicalEmployee).map(option),
      complianceOfficerOptions: positionHoldersFirst(employees.filter(isAdminEmployee).map(option), holderIds),
      nameOf: (id) => employees.find((e) => e.id === id)?.name ?? null,
    };
  }, [employees, opportunity, holderIds]);
}
