import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronDownIcon, Search } from "lucide-react";
import { cn } from "@/lib/utils";

const wordsOf = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether every typed word is somewhere in the option: its label, its detail or its `keywords`. */
function matches(option, typed) {
  const text = [option.label, option.detail, option.keywords].filter(Boolean).join(" ").toLowerCase();
  return wordsOf(typed).every((word) => text.includes(word));
}

/**
 * A SelectField for a long list: the same trigger, with a search box on top of the list. `options` are
 * `{ value, label, detail?, keywords? }`: `detail` is a quiet second line, `keywords` is searched but not shown.
 * `onChange` receives the chosen value, also when the chosen one is picked again.
 */
export function SearchSelect({ options, value, onChange, placeholder, searchPlaceholder = "Search", empty = "Nothing matches.", disabled, className, ...props }) {
  const selected = options.find((o) => o.value === value) ?? null;
  return (
    <Combobox.Root
      items={options}
      value={selected}
      onValueChange={(next) => next && onChange?.(next.value)}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(o) => o.label}
      filter={matches}
      autoHighlight
      disabled={disabled}
    >
      <Combobox.Trigger
        className={cn(
          "group/search-select flex h-[46px] w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 text-left text-[13px] font-semibold text-foreground transition-[color,background-color,border-color,box-shadow] outline-none select-none hover:border-border/80 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[popup-open]:bg-muted data-[popup-open]:ring-1 data-[popup-open]:ring-mauve-4",
          className,
        )}
        {...props}
      >
        <span className={cn("min-w-0 truncate", !selected && "text-muted-foreground")}>{selected?.label ?? placeholder}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[popup-open]/search-select:rotate-180" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} align="start" className="isolate z-popover">
          <Combobox.Popup
            aria-label={searchPlaceholder}
            className="flex max-h-[min(24rem,var(--available-height))] w-(--anchor-width) min-w-64 max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-xl border border-border bg-muted text-foreground shadow-2xl duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fill-mode-forwards data-closed:fade-out-0"
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
              <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <Combobox.Input
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
                className="h-11 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
              />
            </div>
            <Combobox.Empty className="px-4 py-3 text-sm text-muted-foreground empty:hidden">{empty}</Combobox.Empty>
            <Combobox.List className="min-h-0 overflow-y-auto overscroll-contain p-1 empty:hidden">
              {(option) => (
                <Combobox.Item
                  key={option.value}
                  value={option}
                  className="relative cursor-pointer rounded-lg py-2 pr-9 pl-3 text-[13px] font-semibold text-muted-foreground outline-hidden select-none data-highlighted:bg-background data-highlighted:text-foreground data-selected:font-bold data-selected:text-foreground"
                >
                  <span className="block break-words">{option.label}</span>
                  {option.detail && <span className="block text-xs font-normal break-words text-muted-foreground">{option.detail}</span>}
                  <Combobox.ItemIndicator className="absolute top-2.5 right-3">
                    <CheckIcon aria-hidden className="size-3.5 text-muted-foreground/80" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
