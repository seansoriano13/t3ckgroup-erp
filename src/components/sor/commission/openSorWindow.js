/**
 * Opens the SOR window on its Commission view (#1905). Someone who can open the SOR gets all of it; anyone
 * else gets the locked window with the commission in it. GlobalDetailManager decides which.
 */
export const openSorWindow = (opportunityId) =>
  window.dispatchEvent(new CustomEvent("OPEN_ENTITY_DETAILS", { detail: { id: opportunityId, type: "OPPORTUNITY", view: "commission" } }));
