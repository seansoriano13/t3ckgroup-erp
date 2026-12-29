/** The supplier page (#1996): reads that the database gates per viewer, and linking a typed name. */
import { callRpc } from "./callRpc";

const page = (p_supplier, { pageSize, page: at }) => ({ p_supplier, p_limit: pageSize, p_offset: (at - 1) * pageSize });

export const supplierService = {
  getHeader: (supplierId) => callRpc("supplier_page_header", { p_supplier: supplierId }),
  getOrders: (supplierId, paging) => callRpc("supplier_page_orders", page(supplierId, paging)),
  getOffers: (supplierId, paging) => callRpc("supplier_page_offers", page(supplierId, paging)),
  getProblems: (supplierId, paging) => callRpc("supplier_page_problems", page(supplierId, paging)),
  /** `[{ supplier_id, odoo_supplier_id }]` for the suppliers of one Canvass. */
  getCanvassLinks: (canvassId) => callRpc("canvass_supplier_links", { p_canvass_id: canvassId }),
  /** The past of a Canvass's linked suppliers: `[{ supplier_id, odoo_supplier_id, no_orders, late, damaged, short }]`. */
  getCanvassHistory: (canvassId) => callRpc("canvass_supplier_history", { p_canvass_id: canvassId }),
  linkName: (name, supplier) =>
    callRpc("supplier_name_link", { p_name: name, p_supplier: supplier.id, p_supplier_name: supplier.name }),
  unlinkName: (name) => callRpc("supplier_name_unlink", { p_name: name }),
};
