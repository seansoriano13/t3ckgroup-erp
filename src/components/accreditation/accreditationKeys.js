export const accreditationKeys = {
  list: ["accreditations"],
  record: (id) => ["accreditations", id],
  summary: (id) => ["accreditations", id, "summary"],
  access: ["accreditation-access"],
  documentTypes: ["accreditation-document-types"],
  groupAccess: ["accreditation-group-access"],
  batchCandidates: ["accreditation-batch-candidates"],
  hasApprover: ["accreditation-has-approver"],
  token: (inviteId) => ["accreditation-invite-token", inviteId],
};
