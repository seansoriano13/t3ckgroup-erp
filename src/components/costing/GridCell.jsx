import { useState } from "react";

import { cn } from "@/lib/utils";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { SelectField } from "../ui/SelectField";
import StatusBadge from "../StatusBadge";
import { formatPHP } from "../../constants/sor";
import { refusalMessage } from "./gridFormat";
import { stockBadge, STOCK_BADGE_THEME } from "../../constants/stock";

/**
 * One cell you can type in (the Costing Matrix grid). Saves when you leave it, and only if it changed.
 * A refusal (a band error, a bad number) shows under the cell and leaves what you typed there.
 * Read-only where the viewer is outside the column's band.
 */
export function Cell({
  value,
  onSave,
  readOnly,
  label,
  noun = label,
  multiline = false,
  numeric = false,
  money = false,
  required = false,
  align = "left",
  placeholder,
  className,
}) {
  const shown = value === null || value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(shown);
  const [seen, setSeen] = useState(shown);
  const [error, setError] = useState(null);
  const [focused, setFocused] = useState(false);

  // Follow the saved value when it changes under us (a refresh), unless typing.
  if (seen !== shown && !focused) {
    setSeen(shown);
    setDraft(shown);
  }

  // Read-only, it still stands as tall as a box, so a row of fields lines up whoever is looking.
  if (readOnly) {
    return (
      <span className={multiline ? "block whitespace-pre-line py-2 text-sm text-foreground" : cn("flex min-h-9 items-center text-sm tabular-nums text-foreground", align === "right" && "lg:justify-end")} aria-label={label}>
        {shown === "" ? "—" : money ? formatPHP(Number(shown)) : shown}
      </span>
    );
  }

  const commit = async () => {
    setFocused(false);
    if (draft === shown) return;
    let next = draft;
    if (numeric) {
      const text = draft.trim();
      if (text === "") {
        if (required) return setError(`${noun} is needed.`);
        next = null;
      } else {
        const n = Number(text.replace(/,/g, ""));
        // Say which rule was broken: a word that is not a number, a negative amount, or a zero where it must be above zero.
        if (!Number.isFinite(n)) return setError(`${noun} must be a number.`);
        if (n < 0) return setError(`${noun} must be zero or more.`);
        if (required && n === 0) return setError(`${noun} must be more than zero.`);
        next = n;
      }
    }
    try {
      setError(null);
      await onSave(next);
    } catch (err) {
      setError(refusalMessage(err));
    }
  };

  // A money figure at rest reads 13,199.89; focused, it is the plain number to edit.
  const draftNumber = Number(draft.replace(/,/g, ""));
  const atRest = numeric && money && !focused && !error && draft.trim() !== "" && Number.isFinite(draftNumber)
    ? draftNumber.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : draft;

  const shared = {
    value: atRest,
    "aria-label": label,
    "aria-invalid": error ? true : undefined,
    placeholder,
    onFocus: () => setFocused(true),
    onChange: (event) => {
      setDraft(event.target.value);
      if (error) setError(null);
    },
    onBlur: commit,
  };

  return (
    <div className={cn("space-y-1", className)}>
      {multiline ? (
        <Textarea {...shared} rows={3} className="min-h-[72px] rounded-lg px-3 py-2 text-sm" />
      ) : (
        <Input
          {...shared}
          type="text"
          inputMode={numeric ? "decimal" : undefined}
          className={cn(
            // One height and corner with the SelectCell beside it.
            "h-9 rounded-lg px-3 text-sm",
            numeric && "tabular-nums",
            // A long name too wide for its box ends in "…" instead of a cut word.
            !numeric && "text-ellipsis",
            align === "right" && "text-right",
          )}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

const NONE = "__none__";

/**
 * A cell that picks one of a few words (Status, Availability, Source, Completeness). Saves on choosing.
 * A refusal shows under the cell. Read-only where the viewer is outside the column's band.
 * With `clearable`, a dash option clears it back to nothing.
 */
export function SelectCell({ value, options, onSave, readOnly, label, clearable = true, placeholder = "—", className }) {
  const [error, setError] = useState(null);
  const current = options.find((option) => option.value === value);

  if (readOnly) {
    return (
      <span className="flex min-h-9 items-center text-sm text-foreground" aria-label={label}>
        {current?.label ?? "—"}
      </span>
    );
  }

  const choose = async (next) => {
    try {
      setError(null);
      await onSave(next === NONE ? null : next);
    } catch (err) {
      setError(refusalMessage(err));
    }
  };

  return (
    <div className={cn("space-y-1", className)}>
      <SelectField
        aria-label={label}
        size="sm"
        className="w-full text-sm font-normal"
        placeholder={placeholder}
        options={clearable ? [{ value: NONE, label: "—" }, ...options] : options}
        value={value ?? (clearable ? NONE : "")}
        onChange={choose}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A figure worked out from others (a total, a Markup Price): as tall as the boxes beside it, so it lines up
 * with them, and plain, since nobody types it. `strong` for the figure the row is about.
 */
export function Readout({ children, label, strong = false, className, ...props }) {
  return (
    <p aria-label={label} className={cn("flex min-h-9 items-center text-sm tabular-nums text-foreground", strong && "font-semibold", className)} {...props}>
      {children}
    </p>
  );
}

/** The stock badge for a product on the SOR's stock snapshot (a Tender Line picked from an SOR line, or a Component with an Odoo product id). */
export function StockBadge({ quantity, odooProductId, snapshotData }) {
  const product = odooProductId ? snapshotData?.products?.[odooProductId] || null : null;
  const badge = stockBadge({ quantity, product, odooProductId });
  return <StatusBadge label={badge.label} theme={STOCK_BADGE_THEME[badge.kind]} title="Stock" />;
}
