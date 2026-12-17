import { UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import FilterBar from "@/components/ui/FilterBar";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import TabGroup from "../../../components/ui/TabGroup";
import Dropdown from "../../../components/ui/Dropdown";
import { FilterOptionList } from "../../../components/ui/FilterDropdown";

/** A PropertyPill-styled filter that opens a single-choice list. */
export function PillFilter({ label, icon, value, options, onChange }) {
  const current = options.find((o) => o.value === value);
  const active = value !== "ALL";
  return (
    <Dropdown
      usePortal
      trigger={({ isOpen }) => (
        <Button type="button" variant="ghost" className={`property-pill h-auto gap-1.5 rounded-full border-border bg-card px-2.5 py-1.5 text-[12px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground ${active ? "active border-mauve-6 bg-muted font-semibold text-foreground" : ""}`} data-open={isOpen || undefined} aria-haspopup="listbox" aria-expanded={!!isOpen} aria-label={`${label}${active ? `: ${current?.label}` : ""}`}>
          {icon}
          <span>
            {label}
            {active && `: ${current?.label}`}
          </span>
        </Button>
      )}
    >
      {({ close }) => <FilterOptionList options={options} value={value} onChange={onChange} close={close} />}
    </Dropdown>
  );
}

/**
 * Views on the left, narrowing on the right in the one filter surface (FilterBar):
 * a search, the queue's own chips (the My team / System-wide switch first), who it
 * is from and, where the queue has them,
 * the rest of its filters behind "Filters". Under 1536px only the first chip stays
 * on the line and the rest move into that popover (on a phone, all of them), and
 * under 1024px the bar takes its own row under the views, so it never wraps.
 * On a laptop the bar keeps its search, chip and Filters on one line: when the views leave too little
 * room (Task Approvals has five), the whole bar moves under them rather than dropping Filters alone.
 */
export function ApprovalToolbar({
  views,
  view,
  onViewChange,
  people = [],
  person,
  onPersonChange,
  personLabel = "Logged by",
  extraFilters,
  search,
  onSearchChange,
  filters,
  activeCount = 0,
  hasActiveFilters = false,
  onClearAll,
}) {
  const wide = useMediaQuery("(min-width: 1536px)");
  const personOptions = [{ value: "ALL", label: "Anyone" }, ...people.map((p) => ({ value: p.id, label: `${p.name} (${p.count})` }))];
  return (
    <>
      <TabGroup className="max-w-full" size="sm" tabs={views} activeTab={view} onChange={onViewChange} />
      <FilterBar
        search={{ value: search, onChange: onSearchChange, placeholder: "Search requests" }}
        chips={
          <>
            {extraFilters}
            {onPersonChange && people.length > 0 && (
              <PillFilter label={personLabel} icon={<UserRound size={13} className="text-muted-foreground" />} value={person} options={personOptions} onChange={onPersonChange} />
            )}
          </>
        }
        inlineChips={wide ? undefined : 1}
        filters={filters}
        activeCount={activeCount}
        hasActiveFilters={hasActiveFilters}
        onClearAll={onClearAll}
        className="max-lg:w-full! max-lg:flex-none! lg:min-w-fit! lg:flex-nowrap lg:justify-end"
      />
    </>
  );
}

/** Rises from the bottom while rows are selected; the page supplies the actions. */
export function SelectionBar({ count, onClear, children }) {
  if (!count) return null;
  return (
    <div role="region" aria-label="Selection" aria-live="polite" className="fixed bottom-6 left-1/2 z-bar flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2.5 shadow-lg max-md:bottom-0 max-md:left-0 max-md:right-0 max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
      <span className="text-[13px] font-bold">{count} selected</span>
      {children}
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}
