export const accreditationKeys = {
  list: ["accreditations"],
  record: (id) => ["accreditations", id],
  ipasBadge: (ipasId, supplierId) => ["accreditations", "ipas", ipasId, supplierId],
  canvasses: ["accreditations", "canvass"],
  canvass: (canvassId, suppliers) => ["accreditations", "canvass", canvassId, suppliers],
  summary: (id) => ["accreditations", id, "summary"],
  access: ["accreditation-access"],
  documentTypes: ["accreditation-document-types"],
  groupAccess: ["accreditation-group-access"],
  batchCandidates: ["accreditation-batch-candidates"],
  hasApprover: ["accreditation-has-approver"],
  token: (inviteId) => ["accreditation-invite-token", inviteId],
};
