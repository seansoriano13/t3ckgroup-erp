// Paid but not here (#2005): the words and export cells of a row from paid_not_here_rows().
import { IPAS_STATUS_LABELS } from "../constants/ipas.js";
import { daysPastDate } from "./expectedArrival.js";
import { formatDay } from "./ipasPayments.js";

export const waitedLabel = (days) => `${days} ${days === 1 ? "day" : "days"}`;

export const statusLabel = (row) => (row.on_hold ? "On-Hold" : (IPAS_STATUS_LABELS[row.status] ?? row.status ?? "—"));

export const sorText = (row) => (row.sors ?? []).map((sor) => sor.reference).filter(Boolean).join(", ");

/** "4 of 10 Unit": what is still to come of one PO line. */
export const missingAmount = (line) => `${line.missing} of ${line.ordered}${line.unit ? ` ${line.unit}` : ""}`;

const missingText = (row) => (row.missing ?? []).map((line) => `${line.name}: ${missingAmount(line)}`).join("; ");

export const lateDaysOf = (row, today) => daysPastDate(row.expected_on, today);

/** The reader may see money on at least one row. The database sends null otherwise. */
export const showsMoney = (rows) => rows.some((row) => row.paid_amount !== null && row.paid_amount !== undefined);

export function matchesSearch(row, search) {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [row.ipas_number, row.po_number, row.supplier, sorText(row), ...(row.missing ?? []).map((line) => line.name)]
    .some((value) => String(value ?? "").toLowerCase().includes(needle));
}

export const exportHeader = (money) => [
  "IPAS",
  "PO",
  "Supplier",
  "SOR",
  "First payment",
  "Days waited",
  "Expected",
  "Status",
  "Still missing",
  ...(money ? ["Paid", "Order amount", "Currency"] : []),
];

export const exportCells = (rows, money) =>
  rows.map((row) => [
    row.ipas_number ?? "",
    row.po_number ?? "",
    row.supplier ?? "",
    sorText(row),
    formatDay(row.first_paid_on),
    row.days_waited,
    row.expected_on ? formatDay(row.expected_on) : "No date",
    statusLabel(row),
    missingText(row),
    ...(money ? [row.paid_amount ?? "", row.order_amount ?? "", row.currency ?? ""] : []),
  ]);
