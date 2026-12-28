import { FILL_CLASS, fillStyleFromPercent } from "@/utils/progressFill";
import { ChevronLeft, ChevronRight, Divide, Equal, Minus, X as Times } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import StatusBadge from "../../StatusBadge";
import { flowStageTone } from "../../../constants/salesFlow";
import { salesFlowService } from "../../../services/salesFlowService";
import { Button } from "../../ui/button";
import { SelectField } from "../../ui/SelectField";
import { Tooltip } from "../../ui/Tooltip";
import { DATE_PRESETS, SPLIT_PROJECT_TYPES, TONE, paidIfRegular } from "./commissionView";

/** A small colour key. `tone` is a TONE key; `color` is any CSS colour. */
export function Swatch({ tone, color, className }) {
  return <span aria-hidden className={cn("inline-block h-2 w-2 shrink-0 rounded-full", className)} style={{ background: color ?? TONE[tone]?.solid }} />;
}

/** A person's estimated amount, with when it is paid on hover (#1902). `mine` is the viewer's own. */
export function EstimatedAmount({ mine = false, className, children }) {
  return (
    <Tooltip content={paidIfRegular(mine)}>
      <span tabIndex={0} className={cn("rounded-sm tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50", className)}>
        {children}
      </span>
    </Tooltip>
  );
}

/** Two-way switch (e.g. Realized / Projected). */
export function Segmented({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-muted p-0.5">
      {options.map((o) => (
        <Button
          key={o.value}
          type="button"
          variant="ghost"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn("h-7 rounded-md px-3 text-xs font-semibold", value === o.value ? "bg-card text-foreground shadow-xs hover:bg-card" : "text-muted-foreground")}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}

export function PeriodField({ value, onChange }) {
  return <SelectField aria-label="Period" value={value} onChange={onChange} options={DATE_PRESETS} className="data-[size=default]:h-8 min-w-[150px] text-xs font-semibold" />;
}

/** `large` is for a form that is typed from top to bottom. */
export function ProjectTypeSwitch({ value, onChange, large = false }) {
  return (
    <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1" role="radiogroup" aria-label="Project Type">
      {SPLIT_PROJECT_TYPES.map((p) => (
        <Button
          key={p.value}
          type="button"
          role="radio"
          variant="ghost"
          aria-checked={value === p.value}
          onClick={() => onChange(p.value)}
          className={cn("rounded-lg font-medium", large ? "h-9 px-1 text-sm" : "h-8 text-xs", value === p.value ? "bg-card text-foreground shadow-xs hover:bg-card" : "text-muted-foreground")}
        >
          {p.label}
        </Button>
      ))}
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }) {
  if (total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  // First, last, and the pages either side of the current one.
  const nums = [...new Set([0, pages - 1, page - 1, page, page + 1])].filter((n) => n >= 0 && n < pages).sort((a, b) => a - b);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-sm">
      <span className="tabular-nums text-muted-foreground">
        Showing <span className="font-medium text-foreground">{from}–{to}</span> of <span className="font-medium text-foreground">{total}</span>
      </span>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="icon-sm" disabled={page === 0} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft /></Button>
          {nums.map((n, i) => (
            <span key={n} className="flex items-center gap-1">
              {i > 0 && n - nums[i - 1] > 1 && <span className="px-1 text-muted-foreground">…</span>}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-current={n === page ? "page" : undefined}
                onClick={() => onPage(n)}
                className={cn("tabular-nums", n === page ? "bg-muted font-bold text-foreground" : "text-muted-foreground")}
              >
                {n + 1}
              </Button>
            </span>
          ))}
          <Button type="button" variant="outline" size="icon-sm" disabled={page >= pages - 1} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight /></Button>
        </div>
      )}
    </div>
  );
}

export function Meter({ value, max = 100, color = "var(--mauve-12)" }) {
  const width = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
      <span className={`block ${FILL_CLASS}`} style={{ ...fillStyleFromPercent(Math.max(width, value > 0 ? 1.5 : 0)), background: color }} />
    </span>
  );
}

/** A thin bar split into coloured parts: `[{ key, percent, color }]`. */
export function SplitBar({ parts, className }) {
  return (
    <span className={cn("flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted", className)} aria-hidden>
      {parts.map((p) => <span key={p.key} className="h-full" style={{ width: `${p.percent}%`, background: p.color }} />)}
    </span>
  );
}

/** A titled, bordered list of UsageRows. */
export function UsageSection({ title, description, action, children }) {
  return (
    <section className="min-w-0">
      {/* The title and its sentence keep at least 18rem, so on a phone the button (Add rate) moves under them instead of squeezing the sentence into a narrow column. */}
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-[min(100%,18rem)] flex-1">
          <h3 className="text-base font-semibold text-foreground">{title}</h3>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">{children}</div>
    </section>
  );
}

/** Label · meter · number. With `detail` it expands in place behind a chevron. */
export function UsageRow({ indent = false, lead, label, sub, meter, value, valueSub, detail, open, onToggle }) {
  const body = (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-3">
        {detail && <ChevronRight size={14} className={cn("shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-90")} />}
        {!detail && indent && <span className="w-3.5 shrink-0" aria-hidden />}
        {lead}
        <span className="min-w-0">
          {/* On a phone the name wraps like its sentence below, so "Single Salesperson Project" is not cut off. */}
          <span className="block text-sm font-medium whitespace-normal text-foreground sm:truncate">{label}</span>
          {sub && <span className="block text-xs font-normal whitespace-normal text-muted-foreground sm:truncate">{sub}</span>}
        </span>
      </span>
      <span className="hidden w-32 shrink-0 sm:block">{meter}</span>
      <span className="w-24 shrink-0 text-right">
        <span className="block text-sm font-medium tabular-nums text-foreground">{value}</span>
        {valueSub && <span className="block text-xs font-normal tabular-nums text-muted-foreground">{valueSub}</span>}
      </span>
    </>
  );
  return (
    <div>
      {detail ? (
        <Button type="button" variant="ghost" aria-expanded={open} onClick={onToggle} className="h-auto w-full justify-between gap-3 rounded-none px-4 py-3 text-left hover:bg-muted/50 sm:gap-5">
          {body}
        </Button>
      ) : (
        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:gap-5">{body}</div>
      )}
      {detail && open && <div className="border-t border-border bg-muted/30 px-4 py-3 pl-11">{detail}</div>}
    </div>
  );
}

/**
 * The Stage of a deal, the same in the Pool table and the receipt header. A SOR
 * on a Sales Flow keeps a stale `status`, so it shows its flow Stage; only a SOR
 * with no Sale Type shows `status`.
 */
export function DealStageBadge({ deal }) {
  const { data: index } = useQuery({
    queryKey: ["allFlowStagesIndex"],
    queryFn: () => salesFlowService.getAllStagesIndex(),
  });
  if (!deal.saleTypeId) return <StatusBadge status={deal.status} />;
  const stage = index?.stagesById?.[deal.flowStageId];
  if (!stage) return <StatusBadge label="—" theme="mauve" />;
  const flow = index.flowsById[stage.flow_id];
  const stagesOfFlow = index.stagesByFlow[stage.flow_id] || [];
  return <StatusBadge label={stage.name} theme={flowStageTone(stage, flow, stagesOfFlow)} />;
}

const OP_ICON = { "−": Minus, "÷": Divide, "×": Times, "=": Equal };

/** One step of the formula: its sign, its amount and what it is. */
export function FormulaStep({ op, amount, label, hint, strong, tone }) {
  const Icon = OP_ICON[op];
  return (
    <li className="relative flex items-center gap-3 py-2.5 sm:gap-4">
      <span
        className={`relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${strong ? "bg-foreground text-background" : "border border-border bg-card text-muted-foreground"}`}
        aria-label={op}
      >
        {Icon && <Icon size={12} strokeWidth={2.5} />}
      </span>
      <span className={`w-28 shrink-0 text-sm tabular-nums sm:w-36 text-foreground ${strong ? "font-semibold" : ""}`}>{amount}</span>
      <span className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        {tone && <Swatch tone={tone} />}
        <span className={strong ? "font-medium text-foreground" : ""}>{label}</span>
        {hint && <span className="hidden text-xs xl:inline">· {hint}</span>}
      </span>
    </li>
  );
}
