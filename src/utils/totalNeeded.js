// Total needed (#2006): the rows of total_needed_rows() added up per Odoo product and unit.
import { formatDay } from "./ipasPayments.js";
import { formatDateWith } from "./formatDate.js";

/** Quantities are numeric(12,2): added in hundredths so 0.1 + 0.2 stays 0.3. */
const sum = (lines) => lines.reduce((total, line) => total + Math.round(Number(line.quantity) * 100), 0) / 100;

export const amountText = (quantity, unit) => `${Number(quantity).toLocaleString("en-US")}${unit ? ` ${unit}` : ""}`;

/** Earliest date first; lines with no date go last. */
const byDate = (a, b) => (a.needed_on ?? "9999").localeCompare(b.needed_on ?? "9999");

/** The name most lines use (the shortest when tied), without any lines under the first. */
function productName(lines) {
  const counts = new Map();
  for (const line of lines) {
    const name = String(line.product_name ?? "").split("\n")[0].trim();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || a.length - b.length || a.localeCompare(b))[0][0];
}

function group(key, lines, byHand) {
  const sorted = [...lines].sort(byDate);
  return {
    key,
    productId: byHand ? null : sorted[0].product_id,
    name: byHand ? String(sorted[0].product_name ?? "").trim() : productName(sorted),
    unit: sorted[0].unit ?? null,
    total: sum(sorted),
    earliest: sorted[0].needed_on ?? null,
    lines: sorted,
  };
}

/**
 * `products`: one per Odoo product and unit (different units are never added together).
 * `byHand`: items with no Odoo product, one each.
 */
export function groupNeeded(rows) {
  const linked = new Map();
  const byHand = [];
  for (const row of rows) {
    if (row.product_id == null) {
      byHand.push(group(`item:${row.item_id}`, [row], true));
      continue;
    }
    const key = `${row.product_id}:${String(row.unit ?? "").trim().toLowerCase()}`;
    if (!linked.has(key)) linked.set(key, []);
    linked.get(key).push(row);
  }
  return { products: [...linked].map(([key, lines]) => group(key, lines, false)), byHand };
}

export const SORTS = [
  { value: "earliest", label: "Earliest date first" },
  { value: "biggest", label: "Biggest total first" },
];

export const sortNeeded = (groups, sort) =>
  [...groups].sort((a, b) =>
    (sort === "biggest" ? b.total - a.total : byDate({ needed_on: a.earliest }, { needed_on: b.earliest })) ||
    a.name.localeCompare(b.name),
  );

export function matchesSearch(entry, search) {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [entry.name, ...entry.lines.flatMap((l) => [l.product_name, l.sor_reference, l.project_title, l.request_number, l.request_title])]
    .some((value) => String(value ?? "").toLowerCase().includes(needle));
}

export const statusText = (status) => (status === "still_canvassing" ? "Still canvassing" : "To purchase");

export const dateText = (line) =>
  line.needed_on ? `${line.date_kind === "deadline" ? "Deadline" : "Needed by"} ${formatDay(line.needed_on)}` : "No date";

/**
 * The text to send a supplier: product, code, total and unit, and nothing about who it is for.
 * An Odoo name starts with its code in square brackets; a name typed by hand is copied as typed.
 */
export function canvassMessage(entry) {
  const coded = entry.productId == null ? null : /^\[([^\]]+)\]\s*(.+)$/.exec(entry.name);
  return [
    "Good day. Please send us your price for:",
    coded ? coded[2] : entry.name,
    ...(coded ? [`Code: ${coded[1]}`] : []),
    `Quantity: ${amountText(entry.total, entry.unit)}`,
    "Thank you.",
  ].join("\n");
}

const TIME = { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit", hour12: true };

/** `read` is one product's last stock read: undefined, { pending }, { failed } or { free, type, at }. */
export function freeStockText(read) {
  if (!read) return "Free stock not read";
  if (read.pending) return "Reading free stock…";
  if (read.failed) return "Could not read free stock";
  const at = formatDateWith(read.at, TIME, { time: true });
  if (read.type !== "product") return `Not a stock item, read ${at}`;
  return `Free stock ${amountText(read.free)}, read ${at}`;
}

/** Product ids in batches, so one long list is not one long Odoo call. */
export const batches = (ids, size = 80) =>
  Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => ids.slice(i * size, (i + 1) * size));
