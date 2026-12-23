/** React Query keys for the Access page and the group picker (#1836). */
export const accessKeys = {
  all: ["access"],
  overview: ["access", "overview"],
  refusals: (employeeId) => ["access", "refusals", employeeId ?? "new"],
  log: (employeeId) => ["access", "log", employeeId ?? "all"],
};
