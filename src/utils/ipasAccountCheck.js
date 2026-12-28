/** The bank account check (#2003): what the page says and what it greys. The database is what refuses. */
export const ACCOUNT_STOP_TEXT = "Payment is stopped until this account is checked";

export const ACCOUNT_STATE_LABELS = {
  waiting: "Waiting for the call",
  called: "Waiting for Finance",
  confirmed: "Confirmed",
  rejected: "Not the supplier's",
};
export const ACCOUNT_STATE_THEMES = { waiting: "amber", called: "amber", confirmed: "green", rejected: "red" };

/** Whether paying the supplier is stopped on this IPAS (`ipas.accountCheck` from the database). */
export const accountStopped = (ipas) => Boolean(ipas?.accountCheck?.reason);

/** A charge goes to another party, except the freight the supplier puts on its own bill. */
export const chargeStopped = (ipas, kindLabel) =>
  accountStopped(ipas) && Boolean(ipas.freight_billed_by_supplier) && String(kindLabel ?? "").trim().toLowerCase() === "freight";
