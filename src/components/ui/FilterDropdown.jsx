import React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import Dropdown from "./Dropdown";

/**
 * FilterTrigger - A standardized trigger button for filter dropdowns.
 *
 * Classes go through cn() so a caller's `className` actually wins: the SORs
 * register's toolbar trigger sits in a row of h-9 controls, while the triggers
 * stacked inside a filter popover keep the taller default.
 *
 * `count` renders how many filters are currently set — the badge the trigger
 * needs once the filters themselves are folded away behind it.
 */
export function FilterTrigger({
  label,
  isActive,
  isOpen,
  icon: Icon,
  count,
  disabled,
  className,
  labelClassName,
}) {
  return (
    <div
      // Survive labelClassName hiding the text on a narrow screen: a
      // display:none label leaves the accessibility tree, so name it here
      // (same rule as TabGroup).
      title={typeof label === "string" ? label : undefined}
      aria-label={labelClassName && typeof label === "string" ? label : undefined}
      className={cn(
        "flex h-[46px] w-full cursor-pointer items-center justify-between rounded-lg border px-3 transition-[color,background-color,border-color,box-shadow]",
        disabled && "pointer-events-none opacity-50",
        isOpen || isActive
          ? "bg-muted font-medium ring-1 ring-mauve-4"
          : "border-border bg-card hover:border-border/80",
        className,
      )}
    >
      <div className="flex flex-1 items-center gap-2 overflow-hidden">
        {Icon && (
          <Icon
            size={14}
            className={cn("shrink-0", isActive ? "text-foreground" : "text-muted-foreground")}
          />
        )}
        <span
          className={cn(
            "block w-full truncate text-left text-[13px] font-semibold text-foreground",
            labelClassName,
          )}
        >
          {label}
        </span>
        {count > 0 && (
          <span className="shrink-0 rounded-md bg-mauve-5 px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums text-foreground">
            {count}
          </span>
        )}
      </div>
      <ChevronDown
        size={14}
        className={cn(
          "ml-1 shrink-0 text-muted-foreground transition-transform",
          isOpen && "rotate-180",
        )}
      />
    </div>
  );
}

/**
 * FilterTriggerButton - FilterTrigger under a real button, so the chip takes
 * focus and Enter/Space open it (the trigger alone is a styled div). Takes
 * FilterTrigger's props; `popup` names the popup it opens for assistive tech.
 */
export function FilterTriggerButton({ popup = "listbox", disabled, wrapperClassName, onClick, ...trigger }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-haspopup={popup}
      className={cn("block w-full text-left", wrapperClassName)}
    >
      <FilterTrigger disabled={disabled} {...trigger} />
    </button>
  );
}

/**
 * FilterOptionList - A standardized list of options for filter popovers.
 * Shows a search bar when options exceed 5 items.
 */
export function FilterOptionList({ options, value, onChange, close }) {
  const [query, setQuery] = React.useState("");

  const filtered = query.trim()
    ? options.filter((opt) =>
      opt.label.toLowerCase().includes(query.trim().toLowerCase()),
    )
    : options;

  return (
    <div className="flex flex-col">
      {options.length > 5 && (
        <div className="px-2 pt-2 pb-1 border-b border-border">
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search..."
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-muted/50 border border-border rounded-md px-2.5 py-1.5 text-[13px] font-medium text-foreground placeholder:text-muted-foreground outline-none focus:border-mauve-4 focus:ring-1 focus:ring-mauve-4 transition-[border-color,box-shadow]"
          />
        </div>
      )}
      <div className="p-1 max-h-56 overflow-y-auto">
        {filtered.length === 0 ? (
          <p className="text-center text-[13px] text-muted-foreground py-3 font-medium">
            No results found
          </p>
        ) : (
          filtered.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange(opt.value);
                if (close) close();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors cursor-pointer ${value === opt.value
                ? "bg-muted/80 text-foreground font-bold"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
            >
              {opt.label}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * MultiFilterOptionList - Same popover as FilterOptionList, but each option is
 * a checkbox and the popover stays open across picks (a tag filter is "match
 * any of these", not a single value to swap out).
 */
export function MultiFilterOptionList({ options, values = [], onChange }) {
  const [query, setQuery] = React.useState("");

  const filtered = query.trim()
    ? options.filter((opt) => opt.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  const toggle = (value) => {
    if (values.includes(value)) onChange(values.filter((v) => v !== value));
    else onChange([...values, value]);
  };

  return (
    <div className="flex flex-col">
      {options.length > 5 && (
        <div className="px-2 pt-2 pb-1 border-b border-border">
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search..."
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-muted/50 border border-border rounded-md px-2.5 py-1.5 text-[13px] font-medium text-foreground placeholder:text-muted-foreground outline-none focus:border-mauve-4 focus:ring-1 focus:ring-mauve-4 transition-[border-color,box-shadow]"
          />
        </div>
      )}
      <div className="p-1 max-h-56 overflow-y-auto">
        {filtered.length === 0 ? (
          <p className="text-center text-[13px] text-muted-foreground py-3 font-medium">
            No results found
          </p>
        ) : (
          filtered.map((opt) => {
            const checked = values.includes(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(opt.value);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-semibold transition-colors cursor-pointer ${checked
                  ? "bg-muted/80 text-foreground font-bold"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
              >
                <span
                  className={`h-3.5 w-3.5 shrink-0 rounded border ${checked ? "bg-primary border-primary" : "border-border"}`}
                />
                {opt.label}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * FilterSelect - the whole single-choice filter: trigger showing the chosen
 * option's label, popover list underneath. Used for the inline chips of a
 * FilterBar and for the fields inside its Filters popover.
 *
 * `isActive` defaults to "anything other than `allValue`"; `className` lands on
 * the trigger (e.g. `h-9 w-auto` for a chip).
 */
export function FilterSelect({
  options,
  value,
  onChange,
  icon,
  label,
  allValue = "ALL",
  isActive,
  disabled = false,
  className,
  wrapperClassName,
}) {
  const current = options.find((o) => o.value === value);
  return (
    <Dropdown
      usePortal
      disabled={disabled}
      className={cn("min-w-0", wrapperClassName)}
      trigger={({ isOpen, disabled: isDisabled }) => (
        <FilterTriggerButton
          label={current?.label ?? label}
          icon={icon}
          isOpen={isOpen}
          isActive={isActive ?? value !== allValue}
          disabled={isDisabled}
          className={className}
        />
      )}
    >
      {({ close }) => (
        <FilterOptionList options={options} value={value} onChange={onChange} close={close} />
      )}
    </Dropdown>
  );
}

// Default export for convenience
export default {
  Trigger: FilterTrigger,
  OptionList: FilterOptionList,
  MultiOptionList: MultiFilterOptionList,
};
