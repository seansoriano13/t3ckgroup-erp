import { callRpc } from "./callRpc";

/**
 * Retention money (#1986): who collects it, and the day it was collected. The database works out what is still
 * to collect, checks who may change it and writes the history line.
 */
export const retentionService = {
  /** One SOR's, or null when it has no Retention release date or the caller may not see it. */
  getForSor: (opportunityId) => callRpc("sor_retention", { p_opportunity_id: opportunityId }),
  /** A null employee takes the name off. */
  nameCollector: (opportunityId, employeeId) => callRpc("sor_retention_name", { p_opportunity_id: opportunityId, p_employee_id: employeeId }),
  /** "YYYY-MM-DD"; null takes the mark off. */
  markCollected: (opportunityId, collectedOn) => callRpc("sor_retention_collected", { p_opportunity_id: opportunityId, p_collected_on: collectedOn }),
  /** Finance's list, nearest date first. */
  listToCollect: async () => (await callRpc("retention_to_collect")) ?? [],
  /** Only the rows the signed-in person is named to collect, without amounts, for someone outside Finance. */
  listMine: async () => (await callRpc("retention_mine")) ?? [],
};
