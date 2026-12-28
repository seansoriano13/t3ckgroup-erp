import { TableCell, TableRow } from "../ui/table";
import { listDate } from "../../utils/listDates.js";
import { hasArrived, isArrivalLate, isOnTheWay } from "../../utils/expectedArrival";
import { cellsInOrder } from "../../utils/columnOrder";
import { IdentityText } from "../purchasing/list/IdentityCell";
import {
  IPAS_COMPUTATION_STATUS,
  IPAS_WITHHOLDING_LABELS,
  IPAS_SOURCE,
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_PURPOSE_LABELS,
  IPAS_STATE,
} from "../../constants/ipas";
import { formatAmount, raisedByParts, sorLineParts } from "../../utils/ipas";
import { askPriorityLabel } from "../../utils/ipasPaymentAsk";
import HighlightText from "../HighlightText";
import { matchesSorCode } from "../../utils/sorSearch";
import { IPAS_AMOUNT_SOURCE } from "../../utils/ipasFigures";
import IpasStateBadge from "./IpasStateBadge";
import IpasStatusControl from "./IpasStatusControl";
import IpasPaymentStatusPill from "./IpasPaymentStatusPill";

// Hidden on a tablet (768 to 1023px) so the money and Status columns fit; the list heading uses the same rule.
const TABLET_HIDE = "md:max-lg:hidden";

const AMOUNT_SOURCE_NOTE = {
  [IPAS_AMOUNT_SOURCE.PI_QT]: "P.I/QT",
  [IPAS_AMOUNT_SOURCE.ODOO_PO]: "Odoo PO",
};

/** The expected day, red once passed; "No date" while the order is on the way without one. */
function ExpectedDay({ row, prefix = "" }) {
  const arrived = row.state === IPAS_STATE.CANCELLED || hasArrived(row);
  const text = !arrived && row.expected_on ? listDate(row.expected_on) : !arrived && isOnTheWay(row) ? "No date" : null;
  if (!text) return prefix ? null : <span className="text-xs text-muted-foreground">—</span>;
  const late = isArrivalLate(row);
  return (
    <span className={`whitespace-nowrap text-xs tabular-nums ${late ? "font-semibold text-destructive" : "text-foreground"}`} data-testid="ipas-row-expected">
      {prefix}
      {text}
    </span>
  );
}

/** A down or full payment total: blank when none was recorded. */
const paymentTotal = (value, currency) => (value > 0 ? formatAmount(value, currency) : "—");

/**
 * The sheet's money columns (#596): Amount (and which figure it is), Payment
 * scheme, DP, FP and Remaining balance, each in the PO's currency. Read from
 * the IPAS figures; nothing is worked out here.
 */
function moneyCells(figures) {
  const { currency, amount, amountSource, amountBeforeTax, paymentScheme, downPayment, fullPayment, remainingBalance, overpaidBy } =
    figures;
  const money = "text-right text-xs tabular-nums text-foreground";
  return {
    amount: () => (
      <TableCell className="text-right">
        <span className={`block ${money}`} data-testid="ipas-row-amount">
          {amount === null ? "—" : formatAmount(amount, currency)}
        </span>
        {amountSource && (
          <span className="mt-0.5 block text-[11px] text-muted-foreground" data-testid="ipas-row-amount-source">
            {AMOUNT_SOURCE_NOTE[amountSource]}
            {amountBeforeTax ? " · before tax" : ""}
          </span>
        )}
      </TableCell>
    ),
    "payment-scheme": () => (
      <TableCell className="hidden lg:table-cell">
        <span className="block max-w-[12rem] truncate text-xs text-foreground" data-testid="ipas-row-scheme">
          {paymentScheme || "—"}
        </span>
      </TableCell>
    ),
    dp: () => (
      <TableCell className="hidden lg:table-cell">
        <span className={`block ${money}`} data-testid="ipas-row-dp">
          {paymentTotal(downPayment, currency)}
        </span>
      </TableCell>
    ),
    fp: () => (
      <TableCell className="hidden lg:table-cell">
        <span className={`block ${money}`} data-testid="ipas-row-fp">
          {paymentTotal(fullPayment, currency)}
        </span>
      </TableCell>
    ),
    "remaining-balance": () => (
      <TableCell className="text-right">
        <span className={`block ${money}`} data-testid="ipas-row-remaining">
          {overpaidBy > 0 ? `Overpaid by ${formatAmount(overpaidBy, currency)}` : remainingBalance === null ? "—" : formatAmount(remainingBalance, currency)}
        </span>
      </TableCell>
    ),
  };
}

/**
 * One row of the IPAS list. The whole row opens the IPAS (click, or Enter on
 * the focused row); Entity, Project / SO, Raised and Raised by hide
 * below md so the number, Purpose and Status stay in view. `columns` are the
 * list's shown columns, in order: the cells are drawn in that order. `search`
 * is the list's search text: where it matches, the text is highlighted.
 */
export default function IpasRow({ row, onOpen, columns, search = "" }) {
  const raisedBy = raisedByParts(row);

  return (
    <TableRow
      tabIndex={0}
      data-testid="ipas-row"
      onClick={() => onOpen(row.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen(row.id);
        }
      }}
      className={`group cursor-pointer outline-none focus-visible:bg-muted ${row.state === IPAS_STATE.CANCELLED ? "opacity-70" : ""}`}
    >
      {cellsInOrder(columns, {
        ipas: () => (
          <TableCell>
            {/* On a tablet the supplier gets 15rem, enough for most names, since the money columns beside it have room to spare. */}
            <IdentityText reference={<HighlightText text={row.number} search={search} />}>
              <span title={row.supplier || undefined} className="mt-0.5 block max-w-[16rem] truncate text-xs text-muted-foreground md:max-lg:max-w-[15rem]">
                {row.supplier ? <HighlightText text={row.supplier} search={search} /> : "—"}
              </span>
              {/* On a tablet the Odoo PO column is hidden, so the PO number shows here under the supplier. It is drawn
                  from the data attribute, so the row still holds the PO number as text only once. */}
              {row.po_number && (
                <span
                  data-po={row.po_number}
                  className="mt-0.5 hidden font-mono text-xs text-muted-foreground before:content-[attr(data-po)] md:max-lg:block"
                  data-testid="ipas-row-po-tablet"
                />
              )}
            </IdentityText>
          </TableCell>
        ),
        "odoo-po": () => (
          <TableCell className={TABLET_HIDE}>
            <span className="font-mono text-xs text-foreground">
              <HighlightText text={row.po_number} search={search} />
            </span>
          </TableCell>
        ),
        // A cancelled IPAS has no IPAS Status, so its cell says Cancelled instead.
        status: () => (
          <TableCell>
            {row.state === IPAS_STATE.CANCELLED ? (
              <IpasStateBadge state={row.state} />
            ) : (
              <div className="flex max-w-56 flex-col items-start gap-0.5">
                <IpasStatusControl ipas={row} figures={row.figures} />
                {row.status_remark && (
                  <span className="line-clamp-2 text-xs text-muted-foreground" title={row.status_remark} data-testid="ipas-row-status-remark">
                    {row.status_remark}
                  </span>
                )}
                <span className="hidden md:max-lg:block">
                  <ExpectedDay row={row} prefix="Expected " />
                </span>
                {/* On a tablet the Payment status column is hidden, so it shows here under the IPAS Status. */}
                <span className="hidden md:max-lg:block">
                  <IpasPaymentStatusPill figures={row.figures} />
                </span>
              </div>
            )}
          </TableCell>
        ),
        // The expected arrival day (#2004); hidden on a tablet, where it shows under the IPAS Status.
        expected: () => (
          <TableCell className={TABLET_HIDE}>
            <ExpectedDay row={row} />
          </TableCell>
        ),
        // The Payment status (ADR 0055), read from the same figures as the record's pill and the export.
        "payment-status": () => (
          <TableCell className={TABLET_HIDE}>
            <IpasPaymentStatusPill figures={row.figures} />
          </TableCell>
        ),
        // How soon the GM should pay the open ask (#1208); blank when nothing is asked.
        priority: () => (
          <TableCell className={TABLET_HIDE}>
            {row.figures?.paymentAsk?.priority ? (
              <span className="whitespace-nowrap text-xs text-foreground" data-testid="ipas-ask-priority">
                {askPriorityLabel(row.figures.paymentAsk.priority)}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )}
          </TableCell>
        ),
        // Withholding (2307): only a Local IPAS has one (CONTEXT.md); the GM reads it before paying.
        withholding: () => (
          <TableCell className={TABLET_HIDE}>
            {row.source === IPAS_SOURCE.LOCAL && row.withholding ? (
              <span className="whitespace-nowrap text-xs text-foreground" data-testid="ipas-withholding">
                {IPAS_WITHHOLDING_LABELS[row.withholding] ?? row.withholding}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )}
          </TableCell>
        ),
        entity: () => (
          <TableCell className="hidden lg:table-cell">
            <span className="whitespace-nowrap text-xs text-muted-foreground">{row.entity || "—"}</span>
          </TableCell>
        ),
        purpose: () => (
          <TableCell className={TABLET_HIDE}>
            <span className="text-xs font-medium text-foreground">{IPAS_PURPOSE_LABELS[row.purpose]}</span>
          </TableCell>
        ),
        costing: () => (
          <TableCell className={TABLET_HIDE}>
            <span className="text-xs text-foreground" data-testid="ipas-row-costing">
              {IPAS_COMPUTATION_STATUS_LABELS[row.computation_status || IPAS_COMPUTATION_STATUS.ENCODING] ?? "—"}
            </span>
          </TableCell>
        ),
        "project-so": () => (
          <TableCell className="hidden lg:table-cell">
            {row.sors.length === 0 ? (
              <span className="text-xs text-muted-foreground">—</span>
            ) : (
              <ul className="space-y-0.5" data-testid="ipas-row-sors">
                {row.sors.map((sor) => {
                  const { reference, project } = sorLineParts(sor);
                  // A line leads with the SO number; when the search is the SOR number
                  // of an SOR that has an SO number, the SOR number is shown so the match is visible.
                  const showSorCode = Boolean(sor.salesReference && matchesSorCode(search, sor.sorCode));
                  return (
                    <li key={sor.id} className="max-w-[20rem] truncate text-xs text-foreground">
                      <span className="font-mono">{reference ? <HighlightText text={reference} search={search} /> : "—"}</span>
                      {project && (
                        <>
                          {" · "}
                          <HighlightText text={project} search={search} />
                        </>
                      )}
                      {showSorCode && (
                        <span className="ml-1 font-mono text-muted-foreground">
                          (<HighlightText text={sor.sorCode} search={search} />)
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </TableCell>
        ),
        raised: () => (
          <TableCell className="hidden lg:table-cell">
            <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{listDate(row.created_at)}</span>
          </TableCell>
        ),
        "raised-by": () => (
          <TableCell className="hidden lg:table-cell">
            {raisedBy ? (
              <span className="block max-w-[14rem] truncate text-xs text-foreground" data-testid="ipas-row-raised-by">
                {raisedBy.callSign ? `${raisedBy.callSign} · ${raisedBy.name}` : raisedBy.name}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )}
          </TableCell>
        ),
        ...moneyCells(row.figures),
      })}
    </TableRow>
  );
}
