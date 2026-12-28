import { accreditationKeys } from "../accreditation/accreditationKeys";
import { approvalQueueKey, purchaseRequestKeys } from "../purchase-request/queryKeys";
import { ipasKey, ipasPendingPrefix, markIpasListStale } from "../ipas/ipasKeys";
import { transmittalKeys } from "../transmittals/transmittalKeys";
import { approvalRecordKey } from "./approvalKeys";
import { refreshCommission } from "../sor/commission/refreshCommission";

/**
 * After an answer in the Approval Center: the queue, the record's approval, and the record's own
 * page and list. An IPAS or a Transmittal answered here used to keep its old sign-offs on its own
 * page and in its list until the cache ran out.
 */
export function refreshAfterAnswer(queryClient, { typeKey, recordId }) {
  queryClient.invalidateQueries({ queryKey: approvalQueueKey });
  queryClient.invalidateQueries({ queryKey: approvalRecordKey(typeKey, recordId) });
  queryClient.invalidateQueries({ queryKey: purchaseRequestKeys.all(recordId) });
  queryClient.invalidateQueries({ queryKey: ["costing"] });
  if (String(typeKey).startsWith("ipas_")) {
    queryClient.invalidateQueries({ queryKey: ipasKey(recordId) });
    queryClient.invalidateQueries({ queryKey: ipasPendingPrefix });
    markIpasListStale(queryClient);
  }
  if (typeKey === "commission_line") refreshCommission(queryClient, "conditions");
  if (typeKey === "commission_release") refreshCommission(queryClient, "release");
  if (typeKey === "negligence_case") refreshCommission(queryClient, "negligence");
  if (typeKey === "accreditation") {
    queryClient.invalidateQueries({ queryKey: accreditationKeys.list });
  }
  if (typeKey === "transmittal") {
    queryClient.invalidateQueries({ queryKey: transmittalKeys.all });
    queryClient.invalidateQueries({ queryKey: ["transmittalCheckByQueue"] });
  }
}

/**
 * A sign-off made on the record's own page (an IPAS, a Transmittal): the Approval Center list and
 * the sidebar counts read it again, so they stop showing it as waiting.
 */
export function refreshApprovalQueue(queryClient) {
  queryClient.invalidateQueries({ queryKey: approvalQueueKey });
}
