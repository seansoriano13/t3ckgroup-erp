export const supplierKeys = {
  all: ["supplier"],
  supplier: (id) => ["supplier", id],
  header: (id) => ["supplier", id, "header"],
  orders: (id, paging) => ["supplier", id, "orders", paging],
  offers: (id, paging) => ["supplier", id, "offers", paging],
  problems: (id, paging) => ["supplier", id, "problems", paging],
  // The typed names are part of the key, so adding a supplier asks again.
  canvassLinks: (canvassId, names) => ["supplier", "canvass-links", canvassId, names],
  canvassHistory: (canvassId, suppliers) => ["supplier", "canvass-history", canvassId, suppliers],
};
