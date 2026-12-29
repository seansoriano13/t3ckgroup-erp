import { useMemo, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/SelectField";
import StatusBadge from "../StatusBadge";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { formatManilaDate, parseManilaDate } from "../../lib/manilaDate";
import { compareSuppliers } from "../../utils/canvassCompare";
import { formatAmount } from "../../utils/canvassGrid";

const HINT = "text-xs text-muted-foreground";
// The field's name, then the two suppliers; on a phone the name takes its own row. The header and every row share it.
const COLUMNS = "grid grid-cols-2 gap-x-3 px-3 sm:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1fr)]";
const BETTER = { price: "Better price", leadTime: "Shorter" };

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function Value({ field, value }) {
  if (value === null) return <span className="text-muted-foreground">—</span>;
  if (field.key === "validUntil") return formatManilaDate(parseManilaDate(value));
  if (field.key !== "price") return value;
  return (
    <span className="tabular-nums">
      <span className="font-semibold">{formatAmount(value.unitPrice, value.currency)}</span>
      {value.currency !== "PHP" && <span className={cn(HINT, "block")}>{value.php === null ? "No rate" : `${formatAmount(value.php)} at the rate`}</span>}
      {value.total !== null && <span className={cn(HINT, "block")}>Total {formatAmount(value.total, value.currency)}</span>}
    </span>
  );
}

/** One field across the two suppliers. `notQuoted` marks the side that skipped the line. */
function Row({ field, suppliers, quoted, badges }) {
  return (
    <div role="row" className={cn(COLUMNS, "border-t border-border py-2 text-sm text-foreground")}>
      <div role="rowheader" className={cn(HINT, "font-medium max-sm:col-span-2")}>{field.label}</div>
      {suppliers.map((supplier, i) => (
        <div key={supplier.id} role="cell" aria-label={`${field.label}, ${supplier.name}`} className="min-w-0 break-words">
          {quoted && !quoted[i] ? <span className="text-muted-foreground">—</span> : <Value field={field} value={field.values[i]} />}
          {field.better === i && <div className="mt-1"><StatusBadge label={BETTER[field.key]} theme="blue" /></div>}
          {badges?.[i]}
        </div>
      ))}
    </div>
  );
}

function Block({ title, detail, children }) {
  return (
    <div role="table" aria-label={title} className="shrink-0 rounded-lg border border-border">
      <div className="flex flex-wrap items-baseline gap-x-2 px-3 py-2">
        <p className="min-w-0 break-words text-sm font-semibold text-foreground">{title}</p>
        {detail && <p className={HINT}>{detail}</p>}
      </div>
      {children}
    </div>
  );
}

/** The total difference, over the lines both quoted, saying what it leaves out. */
function Total({ comparison, canReadMoney }) {
  const { suppliers, total } = comparison;
  const [a, b] = suppliers;
  const [onlyA, onlyB] = total.only;
  const alone = [onlyA && `only ${a.name} quoted ${count(onlyA, "line")}`, onlyB && `only ${b.name} quoted ${count(onlyB, "line")}`].filter(Boolean);
  const both = `on the ${count(total.lineCount, "line")} both quoted`;
  const headline = !canReadMoney
    ? "Prices are not shown to you."
    : !total.lineCount
      ? "No line has a price from both, so there is no total difference."
      : total.cheaper === null
        ? `Both come to ${formatAmount(total.sums[0])} ${both}.`
        : `${suppliers[total.cheaper].name} is ${formatAmount(total.difference)} cheaper ${both}.`;
  return (
    <div role="group" aria-label="Total difference" className="shrink-0 rounded-lg bg-muted/50 px-3 py-2">
      <p className="text-base font-semibold text-foreground tabular-nums">{headline}</p>
      {total.sums && (
        <p className={cn(HINT, "tabular-nums")}>
          {a.name} {formatAmount(total.sums[0])} · {b.name} {formatAmount(total.sums[1])}
        </p>
      )}
      {alone.length > 0 && <p className={HINT}>They do not quote the same lines: {alone.join(" and ")}.</p>}
      {total.leftOut > 0 && <p className={HINT}>Not in the total, for want of a price or a rate: {count(total.leftOut, "line")}.</p>}
    </div>
  );
}

/**
 * "Compare" on the Canvass grid (#1999): two suppliers side by side with what is the same hidden. A
 * view inside the Canvass window, not another window (ADR 0068). A phone shows one line at a time.
 */
export default function CanvassCompare({ grid, onClose }) {
  const [ids, setIds] = useState(() => grid.suppliers.slice(0, 2).map((s) => s.id));
  const [showAll, setShowAll] = useState(false);
  const [at, setAt] = useState(0);
  const isPhone = useMediaQuery("(max-width: 767px)");

  // A supplier removed by someone else while this is open gives its place to another.
  const [first, second] = useMemo(() => {
    const present = ids.filter((id) => grid.suppliers.some((s) => s.id === id));
    const rest = grid.suppliers.map((s) => s.id).filter((id) => !present.includes(id));
    return [...present, ...rest];
  }, [ids, grid.suppliers]);
  const comparison = compareSuppliers(grid, first, second);

  const back = (
    <Button type="button" variant="outline" size="sm" onClick={onClose} className="max-md:h-10">
      <ArrowLeft size={14} aria-hidden="true" />
      Back to the grid
    </Button>
  );
  if (!comparison) return <div>{back}</div>;

  const { suppliers, terms, lines } = comparison;
  const shownTerms = showAll ? terms : terms.filter((t) => t.differs);
  const shownLines = showAll ? lines : lines.filter((l) => l.differs);
  const index = Math.min(at, Math.max(shownLines.length - 1, 0));
  const onScreen = isPhone ? shownLines.slice(index, index + 1) : shownLines;
  const hiddenLines = lines.length - shownLines.length;
  const sameTerms = terms.filter((t) => !showAll && !t.differs).map((t) => t.label.toLowerCase());

  const pick = (side) => (id) => setIds(side === 0 ? [id, second] : [first, id]);

  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto" data-testid="canvass-compare">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        {back}
        <Button type="button" variant={showAll ? "secondary" : "ghost"} size="sm" aria-pressed={showAll} onClick={() => setShowAll((on) => !on)} className="max-md:h-10">
          Show all
        </Button>
      </div>

      <Total comparison={comparison} canReadMoney={grid.canReadMoney} />

      <div className={cn(COLUMNS, "sticky top-0 z-10 shrink-0 items-center bg-popover py-1")}>
        <span className={cn(HINT, "font-medium max-sm:hidden")}>Compare</span>
        {[first, second].map((id, side) => (
          <SelectField
            key={side}
            aria-label={side === 0 ? "First supplier" : "Second supplier"}
            value={id}
            onChange={pick(side)}
            options={grid.suppliers.map((s) => ({ value: s.id, label: s.name, disabled: s.id === (side === 0 ? second : first) }))}
            className="w-full min-w-0 max-md:data-[size=default]:h-10"
          />
        ))}
      </div>

      {shownTerms.length > 0 && (
        <Block title="The whole quote">
          {shownTerms.map((term) => (
            <Row
              key={term.key}
              field={term}
              suppliers={suppliers}
              badges={term.key === "validUntil" ? suppliers.map((s) => s.expired && <div key="expired" className="mt-1"><StatusBadge label="Quote expired" theme="red" /></div>) : null}
            />
          ))}
        </Block>
      )}

      {isPhone && shownLines.length > 1 && (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <Button type="button" variant="outline" size="icon" aria-label="Previous line" disabled={index === 0} onClick={() => setAt(index - 1)} className="h-10 w-10">
            <ChevronLeft size={16} aria-hidden="true" />
          </Button>
          <span className="text-sm text-foreground tabular-nums" role="status">
            Line {index + 1} of {shownLines.length}
          </span>
          <Button type="button" variant="outline" size="icon" aria-label="Next line" disabled={index === shownLines.length - 1} onClick={() => setAt(index + 1)} className="h-10 w-10">
            <ChevronRight size={16} aria-hidden="true" />
          </Button>
        </div>
      )}

      {onScreen.map((line) => {
        // Who quoted is said only when a side did not; a line neither quoted shows just that.
        const fields = showAll ? line.fields : line.fields.filter((f) => f.differs);
        return (
          <Block key={line.id} title={line.item.name} detail={`${line.item.quantity} ${line.item.unit ?? ""}`.trim()}>
            {!(line.quoted[0] && line.quoted[1]) && (
              <div role="row" className={cn(COLUMNS, "border-t border-border py-2 text-sm")}>
                <div role="rowheader" className={cn(HINT, "font-medium max-sm:col-span-2")}>Quoted</div>
                {suppliers.map((supplier, i) => (
                  <div key={supplier.id} role="cell" aria-label={`Quoted, ${supplier.name}`}>
                    {line.quoted[i] ? "Yes" : <StatusBadge label="Not quoted" theme="amber" />}
                  </div>
                ))}
              </div>
            )}
            {(line.quoted[0] || line.quoted[1]) && fields.map((f) => <Row key={f.key} field={f} suppliers={suppliers} quoted={line.quoted} />)}
          </Block>
        );
      })}

      {!showAll && (
        <p className={cn(HINT, "shrink-0")} data-testid="compare-hidden">
          {[
            shownLines.length === 0 && (lines.length ? "No line differs between them." : "There are no open lines to compare."),
            hiddenLines > 0 && `Hidden as the same: ${count(hiddenLines, "line")}.`,
            sameTerms.length > 0 && `Same for both: ${sameTerms.join(", ")}.`,
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      )}
    </div>
  );
}
