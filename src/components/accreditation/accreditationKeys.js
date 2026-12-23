export const accreditationKeys = {
  list: ["accreditations"],
  record: (id) => ["accreditations", id],
  access: ["accreditation-access"],
  batchCandidates: ["accreditation-batch-candidates"],
  token: (inviteId) => ["accreditation-invite-token", inviteId],
};
