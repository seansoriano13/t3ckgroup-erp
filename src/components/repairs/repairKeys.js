export const repairKeys = {
  all: ["repairs"],
  list: ["repairs", "list"],
  events: (id) => ["repairs", "events", id],
  photos: (id) => ["repairs", "photos", id],
  slipPhotos: (id) => ["repairs", "slip-photos", id],
  people: ["repairs", "people"],
  sors: (term) => ["repairs", "sors", term],
  forSor: (id) => ["repairs", "sor", id],
};
