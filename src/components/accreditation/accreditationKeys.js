export const accreditationKeys = {
  list: ["accreditations"],
  record: (id) => ["accreditations", id],
  access: ["accreditation-access"],
  token: (inviteId) => ["accreditation-invite-token", inviteId],
};
