export const accreditationKeys = {
  list: ["accreditations"],
  record: (id) => ["accreditations", id],
  summary: (id) => ["accreditations", id, "summary"],
  access: ["accreditation-access"],
  token: (inviteId) => ["accreditation-invite-token", inviteId],
};
