import { callRpc } from "./callRpc";

/**
 * A page for each client (#1987). The database works out everything on the page from the SORs the caller may
 * open, and leaves amounts out of the ones whose value they do not see.
 */
export const clientService = {
  /** Null when there is nothing the caller may see; `{ movedTo }` for a record merged into another. */
  async getPage(companyId, { list, page, pageSize }) {
    return callRpc("client_company_page", {
      p_company_id: companyId,
      p_list: list,
      p_page: page,
      p_page_size: pageSize,
    });
  },

  /** The records a Super Admin can merge in. */
  async getOptions() {
    return (await callRpc("client_company_options")) ?? [];
  },

  async merge(loserId, winnerId) {
    return callRpc("client_company_merge", { p_loser: loserId, p_winner: winnerId });
  },
};
